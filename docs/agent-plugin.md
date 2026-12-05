# The DesignLayer agent plugin

To set up without the plugin, paste the prompt in the README's
[With an AI agent](../README.md#with-an-ai-agent) into your agent. It connects
the same MCP server and points the agent at the same skill.

The folder `plugin/` is one installable package for coding agents. It gives an
agent two things:

- **The MCP server entry.** The agent connects to
  `http://127.0.0.1:5747/mcp`, the endpoint that DesignLayer serves while it
  runs. You do not edit a config file by hand.
- **The `designlayer` skill.** The skill teaches the agent the loop: how a send
  arrives, where to edit, and how to report the result back to the designer.
  You do not paste a loop prompt.

The package uses the [Agent Plugins](https://agent-plugins.org/specification)
v1.0.0 format (`plugin.json`, `mcp.json`, `skills/`). A few clients read a
different file, so the package also carries those files. See
[Files in the package](#files-in-the-package).

The plugin does not start DesignLayer. Start DesignLayer first, from your
checkout:

```sh
npx designlayer
```

## Install

Each install is one step. In the commands, `~/design-layer` is the folder of
your DesignLayer checkout. Use your own path.

If you added `designlayer` to the agent's MCP config by hand before (see
[agent-handoff.md](agent-handoff.md#client-config)), remove that entry after
you install the plugin. If you keep both, the agent gets two copies of each
tool.

| Agent | Install step | Checked |
| --- | --- | --- |
| Claude Code | `claude plugin install designlayer --marketplace phil8-li/design-layer` (Claude Code v2.1.292 or later) | Untested |
| Codex (ChatGPT desktop app) | `codex plugin marketplace add phil8-li/design-layer`, then open the Plugins Directory in the ChatGPT desktop app, choose the **DesignLayer** marketplace and install **designlayer** | Untested |
| Cursor | `cp -R ~/design-layer/plugin ~/.cursor/plugins/local/designlayer`, then run **Developer: Reload Window** | Untested |
| Antigravity (App, CLI, IDE) | `agy plugin install ~/design-layer/plugin` | Untested |
| JetSki | `jetski plugin install ~/design-layer/plugin` | Untested. `jetski plugin validate plugin --strict` passes |
| CloudCode | No plugin format for this. Run `cloudcode mcp add` for the server, then `ln -s ~/design-layer/plugin/skills/designlayer ~/.local/share/cloudcode/skills/designlayer` for the skill | Untested |

Notes on each step:

- **Claude Code.** The command adds the marketplace in
  `.claude-plugin/marketplace.json` at the root of the repository, then
  installs the plugin from `plugin/`. In a session, `/plugin install
  designlayer --marketplace phil8-li/design-layer` does the same. Source:
  [Install plugins](https://code.claude.com/docs/en/plugins/install).
- **Codex.** The marketplace file is `.agents/plugins/marketplace.json` at the
  root of the repository. The Codex docs say to install and test a local
  plugin in the ChatGPT desktop app. Source:
  [Package your plugin](https://developers.openai.com/codex/plugins/build).
- **Cursor.** Copy the folder. Do not symlink it: Cursor skips a symlink in
  `~/.cursor/plugins/local` that points outside that folder. On an Enterprise
  plan, an admin must allow local plugin imports. Source:
  [Plugins](https://cursor.com/docs/plugins).
- **Antigravity.** Without the `agy` command, copy the folder to
  `~/.gemini/config/plugins/designlayer`. Antigravity names the server
  `designlayer_designlayer` (plugin name, then server name). Source:
  [Plugins](https://antigravity.google/docs/plugins).
- **CloudCode.** `cloudcode plugin` installs npm code modules, not Agent
  Plugins packages. `cloudcode mcp add` asks for the server; give it the name
  `designlayer`, the remote type and the URL `http://127.0.0.1:5747/mcp`.

## What you get where

| Agent | Tools | Skill | Editor in a panel |
| --- | --- | --- | --- |
| Antigravity App 2.35 | Yes (untested with the plugin) | Yes (untested) | Yes. Checked in Antigravity 2.35.1 by an earlier session, with the server added by hand, not with this package |
| Cursor | Yes (untested) | Yes (untested) | Cursor shows MCP Apps. The DesignLayer panel is untested there |
| VS Code (GitHub Copilot) | Untested | Untested | VS Code shows MCP Apps. The DesignLayer panel is untested there. This doc has no install step for it yet |
| Claude desktop and Claude on the web | Untested | Untested | The Claude apps show MCP Apps. The DesignLayer panel is untested there |
| ChatGPT | Untested | Untested | ChatGPT shows MCP Apps. The DesignLayer panel is untested there |
| Codex desktop | Yes (untested) | Yes (untested) | No. Codex blocks an `http://127.0.0.1` frame in an MCP App, which the panel needs ([openai/codex#45913](https://github.com/openai/codex/issues/45913), open) |
| Claude Code CLI | Yes (untested) | Yes (untested) | No. The [MCP client matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists no MCP Apps support for Claude Code |
| CloudCode | Yes (untested) | Yes (untested) | No |
| Antigravity CLI and IDE | Yes (untested) | Yes (untested) | No. Antigravity documents that they run the tools as plain tools ([MCP Apps](https://antigravity.google/docs/mcp-apps)) |
| JetSki CLI | Yes (untested) | Yes (untested) | No |

Where there is no panel, the skill tells the agent to call
`wait_for_change` and keep the loop going. `open_design_layer` then returns the
editor's address, and `get_selection` still reads what the designer selected.

## Editor beside the chat without a panel

Some agent apps have a built-in browser that opens an address beside the
chat, for example **Simple Browser: Show** in VS Code. Where the agent app has
one, you can show the editor there.

1. Ask the agent to open DesignLayer. It calls `open_design_layer`, and the
   answer gives the editor's address.
2. Open that address in the agent app's browser.
3. Edit, leave notes, and press **Send to agent**. The agent receives the send
   through `wait_for_change`.

An editor shows in one place at a time. If the editor is open in another tab,
opening it in the agent's browser takes it from that tab. All of this section
is untested.

## Files in the package

| File | Read by | Why it exists |
| --- | --- | --- |
| `plugin/plugin.json` | Every Agent Plugins client (Codex, Cursor, Antigravity, JetSki, VS Code) | The portable manifest |
| `plugin/mcp.json` | Agent Plugins clients | The server, as `streamable-http` |
| `plugin/skills/designlayer/SKILL.md` | Every client | The skill |
| `plugin/mcp_config.json` | Antigravity and JetSki | They read `mcp_config.json`, not `mcp.json`, while their Agent Plugins flag is off |
| `plugin/.antigravity-plugin/plugin.json` | Antigravity | Its display name, logo (`plugin/assets/icon.png`) and three suggested prompts |
| `plugin/.claude-plugin/plugin.json` | Claude Code | Claude Code reads its manifest from `.claude-plugin/`, and an MCP entry needs `"type": "http"` |
| `.claude-plugin/marketplace.json` | Claude Code (`--marketplace`) | Points the marketplace at `./plugin` |
| `.agents/plugins/marketplace.json` | Codex (`codex plugin marketplace add`) | Points the marketplace at `./plugin` |

Cursor reads the Agent Plugins files as they are. Its one difference, the
`${CURSOR_PLUGIN_ROOT}` variable, does not apply: the server entry is a URL
with no variables.

`test/plugin-cases.mjs` checks that these files agree: the name, the version
(equal to `package.json`, in every manifest that has one), the MCP port (equal to `ports.mcp` in
`config.mjs`), and the tool names in the skill (equal to the server's).
