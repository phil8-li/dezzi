# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`0.1.0` is the version in `package.json`. It has not been tagged or published.
The entry below describes what `main` contains as of 2026-10-22, taken from the
commit history since the repository was made public on 2026-10-06. It is not a
release announcement.

## [Unreleased]

### Added

- DesignLayer is an MCP App (SEP-1865). In a coding agent that shows MCP apps,
  `open_design_layer` opens the editor in a panel beside the chat. **Send to
  agent** from there posts the notes and edits in the chat as a message, with
  no `wait_for_change` loop, and a new **Send to** setting picks the current
  chat or a new one. The agent can open a page or select an element in the
  editor, and `get_selection` returns the selected element in every agent. The
  element the designer selects is attached to their next message. See
  [docs/agent-handoff.md](docs/agent-handoff.md#the-editor-beside-the-chat).

### Changed

- The editor opens with the inspector alone. The left panel (the app chooser,
  Layers and Design options) stays closed until its toolbar button or ⇧⌘\\
  asks for it, so the app keeps the room.

- The 2026-11-09 cleanup. `npm test` runs `node test/run.mjs`: every suite runs
  to the end, each prints `ok`, `FAIL` or `skipped`, and substring filters,
  `--skip`, `--from`, `--list` and `--jobs` pick what runs. A new suite needs no
  `package.json` edit. MCP replies say more: a `wait_for_change` timeout carries
  `reason` and the measured `waitedSeconds`, a failed call carries `code` and
  `next`, `sessionPrompt` ends with the change id, and `list_changes` accepts
  `applied`. **Send to agent** marks what it carried, so the next brief labels
  those items **Sent before:**, and a send that reached no agent keeps the list.

- A direct edit in the Design panel, text retyped on the page, a layer reorder
  and a delete each become a note in the Changes tab, in plain words, and
  DesignLayer no longer writes them to source. **Send to agent** hands every
  note to the coding agent, and the copied or sent brief adds instructions for
  each edit: the exact CSS, the Tailwind class to write, and where to edit.
  **Apply to code** and the Ready / In your files / Needs the agent badges are
  gone.

- The landing page, its launch films and the film archive moved to
  [phil8-li/design-layer-landing-page](https://github.com/phil8-li/design-layer-landing-page),
  served at https://phil8-li.github.io/design-layer-landing-page/. A clone of
  this repository checks out the tool alone. The old address redirects there,
  and the Mac download keeps its address.

### Removed

- The Code tab (Copy as code stays in the layer header), the component insert
  from the Libraries section, the routes `/source/insert`, `/source/remove` and
  `/angular/apply`, the `tailwind.version` and `app.openQuery` config keys, and
  twelve one-off review tools under `tools/`.

### Fixed

- The toolbar no longer sits under the inspector in a narrow window. Below
  about 860px wide, most loads left its last controls behind the panel until
  the window was resized.

- A page on another localhost port can no longer queue agent work or write
  files with a plain form POST. Two quick lint fixes in one file both land.
  Stopping an editor answers a waiting agent instead of cutting its connection.

- Cloning the repository works on a Mac whose `~/.gitconfig` requires Git LFS
  but whose Terminal has no `git-lfs`. The clone stopped at the first launch
  film cut and left a `design-layer` folder with no `package.json`, so
  `npm install` failed.

## [0.1.0] - 2026-10-22

### Added

- A visual editor that proxies a running dev server and writes edits back into
  component source. React hosts are Next.js, Vite, and Create React App.
  Angular is detected from `@angular/core` and edited as a first-class host.
  The host app does not import this package.
- Direct writes for the edits the source writer can spell: Tailwind utility
  classes on React, and static `style`, `class`, and text in Angular templates.
  Insert and delete splice the element out of JSX or the template. Anything the
  writer refuses stays in the Changes tab instead of being guessed.
- An inspector for layout, spacing, typography, fill, and effects, a layers
  pane, and canvas view, which lays every route out as a frame.
- Design tokens, components, and icons read from the host: a manifest or
  adapter, Tailwind v3 and v4 aliases, and an icon set. `DESIGN.md` carries the
  same token values the code does, and the suite fails when the two drift.
- Notes pinned on elements. **Send to agent** hands the notes and the edits no
  commit can write to a coding agent over MCP at `127.0.0.1:5747/mcp`
  (`wait_for_change`, `list_changes`, `get_change`, `resolve_change`). Copy
  still puts the same brief on the clipboard. Setup snippets cover Claude Code,
  OpenCode, Cursor, and VS Code.
- A start screen that can launch the dev server, and one editor per app so
  opening a second prototype does not replace the first. The same MCP endpoint
  stays up across apps, and each change names its `projectRoot`.
- A Mac Dock app: a Chrome web app in its own profile, plus a login LaunchAgent.
  Tabs can be renamed, reordered, and moved between windows. The app checks
  GitHub for a newer `main` and can update a checkout in place.
- A landing page in `landing/`, deployed to GitHub Pages from `main`.
- A loopback-only security boundary: every route checks the peer address,
  `Host`, and `Origin`, the servers bind `127.0.0.1`, and a file allowlist is
  what stands between the browser and the rest of the project root.

### Changed

- Dependency updates since the public import, including Motion 14, motion-panels
  0.6.1, ws 8.22, and `@babel/parser` 8, with third-party notices regenerated
  from those versions. GitHub Actions steps are on checkout, setup-node,
  upload-pages-artifact, and deploy-pages current major versions.

[0.1.0]: https://github.com/phil8-li/design-layer/commits/main
