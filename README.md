<img src="desktop/mac/icons/icon-512.png" alt="" width="96" height="96">

# DesignLayer

[![CI](https://github.com/phil8-li/design-layer/actions/workflows/ci.yml/badge.svg)](https://github.com/phil8-li/design-layer/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/github/license/phil8-li/design-layer)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/phil8-li/design-layer)](https://github.com/phil8-li/design-layer/releases)

**Edit your running React or Angular app like a Figma file. Your coding agent puts every change in your source code.**

DesignLayer sits in front of your dev server as a proxy. Select anything on the
page and change its layout, spacing, type, or design tokens: DesignLayer shows
the edit on the page and writes it down as a note. Leave your own notes beside
them, and your coding agent makes every change in code over MCP.

![DesignLayer editing a live Next.js page: layers on the left, the selected headline in the middle, the design inspector on the right](docs/images/hero.webp)

- **Edit, and keep it.** Layout, spacing, typography, fill, effects and delete — each edit becomes a note your agent writes into real source.
- **Margin and padding as a box.** The Design tab draws an element's margin and padding as nested boxes, four sides each, the way a browser's inspector does.
- **Rulers and guides.** One toolbar button frames the page with rulers in page coordinates; drag out guides that elements snap to.
- **Your design system, not ours.** Token pickers, components, and icons come from whatever your app already loads.
- **Comment instead of coding.** Pin notes on elements and send them with your edit notes, and the source they point at, to Claude Code, Cursor, VS Code, or any MCP client.
- **Draw on the page.** In Notes mode, drag to circle, underline or point; the brief tells your agent what each stroke marks.
- **Nothing to install in your app.** Your app never imports DesignLayer. Stop the proxy and it leaves no trace.

## Quick start

Requires Node 20.9+ and a React (Next.js or Vite) or Angular app with a dev script, or a folder of plain HTML pages on a static server.

```sh
git clone https://github.com/phil8-li/design-layer.git
cd design-layer && npm install
npx designlayer
```

A start screen opens in your browser. Pick your app (running or not), point it at
the project folder, and press **Start editing**. DesignLayer starts the dev server if
needed and puts the editor around your app.

Already know the port? `npx designlayer --dev --open 3000`.

On a Mac you can keep it in your Dock instead (needs Chrome). From the same
checkout:

```sh
node desktop/mac/install.mjs
```

## With an AI agent

Paste this into your coding agent. On a Mac, step 4 installs a LaunchAgent that
keeps DesignLayer running.

```text
Set up DesignLayer for me. It is a visual editor that runs beside my app's dev server. My app never imports it: do not add it to this project's package.json.

1. If I already have a DesignLayer checkout, use it in place of ~/design-layer. If ~/design-layer does not exist: git clone https://github.com/phil8-li/design-layer.git ~/design-layer, then run npm install in it. It needs Node 20.9 or later.
2. Add DesignLayer to your own MCP settings: a remote (HTTP) server named designlayer at http://127.0.0.1:5747/mcp. Never add it as a local (stdio) command. If you cannot change your own settings, tell me the exact step.
3. Add this line to my own instructions file for this project (for example CLAUDE.local.md), or ask me which file to use: "For DesignLayer work, follow ~/design-layer/plugin/skills/designlayer/SKILL.md."
4. On a Mac with Google Chrome, run node ~/design-layer/desktop/mac/install.mjs. It installs a LaunchAgent that starts DesignLayer at login and keeps it running, and a DesignLayer app for the Dock. If DesignLayer is already in my Dock, skip this step. It takes up to two minutes and opens the DesignLayer window. If it fails, show me its last lines. Anywhere else, tell me to run npx designlayer in ~/design-layer.
5. Do not wait for DesignLayer's tools (wait_for_change, open_design_layer and the rest). They answer only while an app is open in DesignLayer, and some agents need a restart to see them. Tell me: "DesignLayer is set up. Pick this app on its start screen, change anything, and press Send to agent."
```

To get design options for a page, ask your agent: "add DesignLayer design
options for this". They show in the **Design options** tab.

## See it

| Leave notes for your agent | Use your own tokens |
| --- | --- |
| ![Numbered notes pinned on the page and listed in the Changes tab](docs/images/notes.webp) | ![A color token picker listing the app's own tokens](docs/images/tokens.webp) |
| **Every page at once** | **One list of edits and notes** |
| ![Canvas view: every route of the app laid out as frames on a board](docs/images/canvas.webp) | ![The Changes tab with edits and notes ready to send](docs/images/changes.webp) |

## Connect your coding agent

The editor serves MCP at `http://127.0.0.1:5747/mcp`. Add it as a **remote** server:

```sh
claude mcp add --transport http designlayer http://127.0.0.1:5747/mcp
```

Then point your agent at the skill, `plugin/skills/designlayer/SKILL.md`, or
install the [agent plugin](docs/agent-plugin.md): the skill teaches your agent
the loop, and pressing **Send to agent** hands it the next batch. Details:
[docs/agent-handoff.md](docs/agent-handoff.md).

DesignLayer is also an MCP App. In an agent that shows MCP apps, such as
Antigravity, ask it to open DesignLayer or choose it in the side panel: the
editor opens beside the chat. **Send to agent** then posts your notes and edits
in that chat, the current one or a new one, and the agent can open a page or
select an element in the editor. Details:
[The editor beside the chat](docs/agent-handoff.md#the-editor-beside-the-chat).

Or let the editor start the agent. **Send to** in the Changes tab lists the
coding agents installed on your Mac; pick one, and **Send to agent** starts it
in the project folder with your notes, shows what it is doing, asks you its
permission questions, and can stop it or undo its files. It is your agent,
under your sign-in; DesignLayer holds no key. Details:
[DesignLayer starts the agent](docs/agent-handoff.md#designlayer-starts-the-agent).

Working on this repo with an agent? Point it at [AGENTS.md](AGENTS.md).

## Documentation

| Read | For |
| --- | --- |
| [Using DesignLayer](docs/using.md) | Start screen, shortcuts, panels, canvas view, CLI flags, Mac app |
| [Configuration](docs/configuration.md) | Tailwind, design-system manifests and adapters, icons, companions |
| [Angular hosts](docs/angular.md) | How Angular apps are detected and edited |
| [Agent handoff (MCP)](docs/agent-handoff.md) | The MCP tools, the wait/apply/resolve loop, what the designer sees after a resolve, and the editor in your agent's panel |
| [Chores that edit code](docs/agent-chores.md) | For an agent: moving a dev server to another port, where app names live, what is not supported yet |
| [Agent plugin](docs/agent-plugin.md) | One installable package (MCP entry plus a skill) for Claude Code, Codex, Cursor, Antigravity and JetSki |
| [Architecture](docs/architecture.md) | What it writes, security model, performance, file layout |
| [Testing](docs/testing.md) | Running the suites, host-pinned tests |
| [Mac app](desktop/mac/README.md) | Install DesignLayer as a Dock app |

## Landing page

The marketing site is at
**[phil8-li.github.io/design-layer-landing-page](https://phil8-li.github.io/design-layer-landing-page/)**.
Its source and launch films live in
[phil8-li/design-layer-landing-page](https://github.com/phil8-li/design-layer-landing-page),
so a clone of this repository is the tool alone.

## Contributing

A fresh clone is green: `npm install && npm test`. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), and look for issues labeled
[`good first issue`](https://github.com/phil8-li/design-layer/labels/good%20first%20issue).
Security reports go through [SECURITY.md](SECURITY.md), not public issues.

## License

[MIT](LICENSE) © Haoyang (Phil) Li. Third-party code is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). What shipped is in
[CHANGELOG.md](CHANGELOG.md).
