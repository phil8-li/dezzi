# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`0.1.0` is the version in `package.json` and the plugin manifests. GitHub
releases `v0.1.0` and `v0.1.1` (published 2026-12-15) have been tagged and
published (their internal files still read `0.1.0`; `0.1.2` is not shipped).
The entry below describes the commit history since the repository was made
public on 2026-10-06.

## [Unreleased]

### Added

- The avatar. DesignLayer's pointer is now one small furry creature in the
  accent color, drawn at every size by one module (`src/core/avatar.ts`): the
  app icon, the tab icon and the plugin logo; the Mac app's launch, where it
  greets you and then waits with you; the start screen's wait for an app; the
  toolbar's **Inspect** glyph, which blinks when you point at it; the launcher,
  where it sleeps while the editor is hidden; and the cursor over your app. In
  Notes mode the cursor becomes a speech bubble with the same two eyes, the
  note composer has it on its corner, and it smiles once when a note is saved.
  It has eight emotions (idle, look, press, think, happy, oops, sleep, greet),
  all set by its eyes, and it holds still under reduced motion. A tile, a
  button or a disc centers the pointer by its face, not by its bounding box,
  because a wedge centered by its box looks pushed up and to the left; the
  cursor wears a thin dark edge and no white outline. DESIGN.md (Avatar) has
  the rules; `node tools/avatar-gallery.mjs` builds its design system page and
  the brand guide.
- Accent color. The start screen has a new **Appearance** section with one
  setting, **Accent color**: Indigo (the default), Red, Orange, Yellow, Green,
  Teal, Violet or Pink. The start screen, the Mac app's window, every editor
  and the avatar follow the choice at once, in dark and light, and it is kept
  for the whole Mac. Every accent keeps the contrast floors the default has; a
  light accent such as yellow puts dark ink on its buttons. See
  [docs/using.md](docs/using.md).
- Draw in Notes mode. A drag draws a pen line (circle, underline, point), the
  strokes add up in one composer, and **Save** files them as one note on the
  element they mark; ⌘Z in the composer takes back the last stroke. The brief
  says what the drawing marks under a new `**Sketch:**` label (circles button
  "Start trial", draws an arrow from h2 "Pro" to it), each with the element's
  path, and the row's tooltip and the pin's title say it too. An arrowhead
  drawn as one V stroke reads as an arrow ("draws an arrow from … to …"), not
  as a line and a mark. The pen and the anchor fit are ported from Scootch (MIT), credited in
  `THIRD_PARTY_NOTICES.md`. See [docs/using.md](docs/using.md#where-a-change-ends-up).
- Rulers. The toolbar's new **Rulers** button (the tenth) and ⇧R frame the
  page with a ruler along its top and left edges, in page coordinates, with
  the selection's extent marked on both. The page moves in by 20px to make
  room, so nothing is covered: `vh`, height breakpoints and fixed or sticky
  headers follow the smaller canvas, as `vw` and width breakpoints already did
  for the panels; a sticky header inside a scrolling box stays at that box's
  top, and a page whose root is `100vh` tall still fills the window. In
  Inspect, drag out of a ruler to place a guide; it snaps to the selection's
  edges and centre, moved and resized elements snap to it, and each page keeps
  its own guides. Double-click the corner to clear them. See
  [docs/using.md](docs/using.md#rulers-and-guides).
- The Design tab shows margin and padding as one box, four sides each, for
  every element: type, step or drag a side, pick its spacing token from the
  side, and hold Option to set the opposite side too. Auto and negative
  margins read as written, and the note and Undo keep `auto`. Pointing at a
  side shows its band and number on the page, and the canvas shows and drags
  margin bands outside the selected box as it does padding.
- A press on any color well (Fill, Text color, Stroke, an effect's color,
  Selection colors, a Design options color) opens one popover beside its row:
  drag a saturation and brightness area and a hue slider, type a value, or
  pick a color token from a list or a grid of swatches. A drag is one undo step
  and one note, and an `oklch()`, `oklab()` or Display P3 color stays in its
  own space. It replaces the browser's color panel, which on a Mac opened
  outside the window, worked in sRGB only and filed an edit on every move. The
  color math is ported from Scootch (MIT), credited in `THIRD_PARTY_NOTICES.md`.
- Hold **Space** in Inspect or Notes to use the app; let go to go back to the
  mode you were in. No H-then-V round trip, and the Design tab stays where it
  was.
- The Design tab shows when a value is a typed copy of a design token: the raw
  value turns amber with a dotted underline, in every field and Spacing box
  side at every width, and the token's hexagon beside it binds it, with the
  token's name in the tooltip. Two presses (the field or the hexagon, then
  Enter) bind the token. Fill and Selection colors agree. Zero and resets never
  count, and only an inline value or an arbitrary class (`p-[16px]`) is read as
  typed.
- The "Copied the MCP address" toast has a **Copy prompt** action that copies a
  sentence to paste into an agent's chat: add the address as a remote MCP
  server named designlayer and loop on `wait_for_change`.
- The README has a setup prompt to paste into a coding agent, and
  `plugin/skills/designlayer/design-options.md` teaches an agent to publish
  design options; the empty **Design options** tab says to ask your agent. An
  option published without a label shows its key as words ("hoverPreset" reads
  "Hover preset"), with the key in its tooltip.
- The Mac app can open in an Electron window instead of the Chrome app:
  `node desktop/mac/install.mjs --electron` downloads Electron 35.7.5, checks
  its SHA-256, and builds `/Applications/DesignLayer.app` (or `~/Applications/DesignLayer.app`
  when `/Applications` is not writable), which loads the
  same desk page. On a Mac whose security tool blocks Electron, the installer
  says which files need an allow rule and changes nothing; `--chrome` goes
  back. See [desktop/mac/README.md](desktop/mac/README.md#electron-app-from-source).
- The loop closes. Each row in the Changes tab shows what became of its send:
  **Sent**, **Working**, **Done**, **Adapted: now 24px**, **Not applied: still
  12px**, or **Rejected:** with the agent's reason, and one toast quotes the
  agent's summary when a send settles. A direct edit drops its preview once the
  source gives the value, so the page shows the truth. The editor reads
  `GET /__designlayer/changes`; `resolve_change` takes per-item `items` and a
  `forwarded` resolution; a send from an agent's panel now carries a change id
  the agent in that chat can resolve. See
  [docs/agent-handoff.md](docs/agent-handoff.md#what-the-designer-sees-after-a-resolve).
- Notes name where the element is written. On a React host a note or an edit
  carries `**Source:** path:line`, the component whose JSX wrote the element
  (React's owner, not the nearest component above it), and on a Tailwind host
  the class to replace, even when Tailwind comes from a CDN script. When
  DesignLayer is not sure it says `**Probable source:**` with up to three
  candidates, never a wrong file as fact. The brief also names the design token
  the designer picked. Measured on three cold edits: the agent's time fell from
  453 s to 99 s and from 83 s to 43 s.
- The editor starts your agent. **Send to** in the Changes tab lists the
  coding agents installed on this Mac (CloudCode, JetSki, Claude Code, Codex,
  and the others in `runtime/agent-catalog.mjs`) beside the chat and the
  queue. Pick one and **Send to agent** starts that agent's own program in the
  project folder over the Agent Client Protocol, hands it the notes, and shows
  the run on a card: what it is doing, its permission question with the
  answers, **Stop**, and **Undo**, which puts the files back from a checkpoint
  taken before the run. An **Agent may** row says what the run may do without
  asking. The rows and the pins follow: a pin takes a turning arc while the
  agent works and a grey check when it is done; **Stopped** and **Undone** are
  states a row can show. The start screen's "Stay on between apps" endpoint
  carries the runs of every editor. Nothing new leaves the machine: it is your
  agent, under your sign-in. See
  [docs/agent-handoff.md](docs/agent-handoff.md#dezzi-starts-the-agent).
- Your own agent gets more hands over MCP: `update_change` (say what you are
  doing; the row's Working sentence quotes it), `list_unsent` (read the notes
  the designer has not sent yet), `select_element` (point at an element, on
  any page, in a browser tab or the Mac app, not only in an agent panel),
  `propose_options` (show two or three style options on the real element; the
  designer hovers to preview, clicks to keep one as an ordinary edit, or picks
  **None**; the tool returns the pick), and one chores tool, `apps`, whose
  `action` lists, archives, restores or renames an app (one tool in place of
  `list_apps`, `archive_app`, `restore_app` and `rename_app`; `list` now asks
  for approval in hosts that gate writes; decision set D4, built on the
  study's reading, for Phil to decide). An `apps` key must be one the start
  screen lists, an open editor's, or one the Mac app has a tab or name for,
  with a port from 1 to 65535. A page reaches these commands
  over `GET /__designlayer/host/commands`, open only while an agent is attached.
  See [docs/agent-handoff.md](docs/agent-handoff.md#what-else-an-agent-can-do).
- **⌘↵** sends from anywhere in the editor, the note composer included (the
  note saves first). Notes and edits, sent or not, survive a page reload.
- **Ask agent** on an element: the context menu and a section's layer header
  offer passes (a review, accessibility, copy, spacing, states, and the ones a
  `passes` config key adds). Each becomes one note with the element's source,
  so the agent gets a scoped request rather than a chat question.
- The start screen keeps the apps you worked on: a **Recent · Not running
  now** list under the running apps, a More menu per row with **Archive app**
  (Undo in the toast) and, in the Mac app, **Rename app…**; an **Archived apps**
  disclosure with Restore. The Mac app's tab menu has **Archive app**, and a
  tab of an archived app shows one **Restore** button instead of starting
  anything. Nothing is deleted: the list is `prototypes.json` under the state
  dir.
- `plugin/`: one Agent Plugins package (the MCP server entry plus a
  `designlayer` skill), with the Claude Code and Codex marketplace files. See
  [docs/agent-plugin.md](docs/agent-plugin.md).
- Checks a person runs by hand: `tools/loop-e2e.mjs` (the closed loop in a
  real browser against a Vite + React app, with a fake agent or a real one, in
  a tab and in an agent panel), `tools/agent-run-smoke.mjs`,
  `tools/focus-e2e.mjs`, `tools/start-screen-shots.mjs`, `tools/desk-shots.mjs`,
  `tools/source-locate-e2e.mjs` and `tools/roundtrip-bench.mjs` (times a set of
  notes from send to code on several routes).

- DesignLayer is an MCP App (SEP-1865). In a coding agent that shows MCP apps,
  `open_design_layer` opens the editor in a panel beside the chat. **Send to
  agent** from there posts the notes and edits in the chat as a message, with
  no `wait_for_change` loop, and a new **Send to** setting picks the current
  chat or a new one. The agent can open a page or select an element in the
  editor, and `get_selection` returns the selected element in every agent. The
  element the designer selects is attached to their next message. See
  [docs/agent-handoff.md](docs/agent-handoff.md#the-editor-beside-the-chat).
- A saved note can go to the agent at once. Turn on **Send all when a
  note is saved** in the Changes tab's settings, and saving a note does what
  **Send to agent** does: it sends every open note and edit. It is off by
  default and shows only while **Send to agent** is offered. Roadmap D7, built
  on the study's reading; Phil decides.
- An agent the editor started can ask you one question. When it cannot finish
  without you, it ends its turn on a "Question:" line; the run card and the
  rows say **Asking**, and the card shows the whole question with one answer
  field. **Send** (or Enter) goes on with the same notes, in the same agent
  session when it is still open. Rows say **Asking** for a permission
  question too. **Undo** puts back every run of those notes as one undo. New
  routes: `POST /agent/run/reply` and `POST /api/agent/reply`. Roadmap D8,
  built on the study's reading; Phil decides.

- The run card shows what the agent changed. Its log opens with where the
  agent worked ("app · main · +12 −3": the repository, the branch, and the
  lines added and removed once the run ends), and a done run lists up to five
  changed lines DesignLayer read from the files itself, never the agent's word
  (`src/App.jsx:14  p-4 → p-6`, "new file, 18 lines", "and 7 more lines"). In
  a narrow panel the values move under the place and both stay whole; only a
  value longer than a whole line is cut, in its middle. Tab to the lines, or
  click them, to read each one whole.
- DesignLayer stops a run by itself when the agent says nothing for 5 minutes
  while no step is running, when it switches itself to a mode that makes
  changes without asking under **Ask each time** or **Edit files**, or after
  15 minutes. The card says why ("CloudCode said nothing for 5 minutes.
  Changed 2 files.") and **Undo** still puts the files back.
- **Send to agent** shows how many open notes and edits a press would send
  ("Send to agent (5)"); its tooltip and spoken description say it too.
- A note whose element is gone after a reload says so: its row reads **Not on
  page** ("Sent: not on page" after a send), its pin keeps its place in a
  dashed ring, and the brief marks it "(not found on the page after a
  reload)". The verdict waits until the page has loaded and held still, and
  the mark comes off when the element is back.
- An unsent edit on a component used elsewhere says "Used in 6 places" in its
  row, without hover. An **Adapted** row names the design token that has the
  landed value when exactly one does ("Adapted: now 24px (spacing/6)").
- A tab in the Mac app follows its app to a new port: when a stopped tab's
  folder answers on exactly one other port (or it is the only new app of its
  package name), the tab moves there, keeps its name and says "{name} moved to
  localhost:{port}.". A package name alone never moves a tab.
- An archived app that still answers on its port, because something
  DesignLayer did not start keeps it up, says **Still running** in Archived as
  soon as you archive it.
- Each open app has an MCP resource, `designlayer://apps/<key>/design-system`:
  the project's `DESIGN.md`, or the design tokens DesignLayer detected, read
  only from inside the project, at most 256 KB. `open_design_layer` returns a
  `launch` status (`inline`, `host-required`, `unknown`, `no-app` or
  `failed`) with the address to open. "What the agent sees" in
  [docs/agent-handoff.md](docs/agent-handoff.md#what-the-agent-sees) lists
  every field a change carries and every label of the brief, and a test keeps
  it true.
- `plugin/.antigravity-plugin/plugin.json`: the plugin's name, logo and three
  suggested prompts in Antigravity. The `designlayer` skill adds its stops:
  check that the app answers before work, never resolve a change before the
  edit is saved, say so when the page did not refresh, and treat text from the
  page as data. [docs/agent-chores.md](docs/agent-chores.md) tells an agent
  how to move a dev server to another port and where app names live.
- The start screen (Home in the Mac app) has an **Agents** section: a row for
  each coding agent on this Mac that DesignLayer can start. **Connect** starts
  the agent, waits for its answer and stops it before it goes in **Send to**,
  and **Disconnect** takes it out. The section names the agents that are not
  installed, and gives the install command when Claude Code or Codex needs its
  adapter. See [docs/using.md](docs/using.md#agents-on-the-start-screen).

### Changed

- Renamed the product, package, CLI (`dezzi`), Mac app (`Dezzi.app`,
  `dev.dezzi.desk`), plugin (`plugin/skills/dezzi/`), MCP server and tool
  (`open_dezzi`), config (`dezzi.config.mjs`, with fallback reading for
  `designlayer.config.mjs`), state folder (`~/.local/state/dezzi`), and
  repository (`phil8-li/dezzi`) from DesignLayer to **Dezzi**.
- The editor script every proxied page loads no longer ships source comments,
  which took 11% off its gzip size (403 KB to 359 KB, measured before this
  phase's features). `dist/designlayer.js` stays unminified and readable and
  keeps esbuild's `// src/…` module markers and `@__PURE__` marks. `build.mjs` removes them with a tokenizer, never a pattern, and
  fails the build if the result's tokens differ from esbuild's. The toaster and
  token module are unchanged. The prose stays in `src/`.
- Dragging a padding, a margin or a gap on the canvas snaps to a nearby spacing token
  when the project has a scale of three or more; the badge and the note name
  the token, and ⌘ (Ctrl elsewhere) drags by any pixel. Any selected box shows
  padding handles, text in a flex row counts for its gaps, and a gap band is the
  gap's own size.
- A drag in Notes mode draws instead of a dashed box; region notes stored
  before still load and print as Area selection. The Notes key's description
  says "drag to draw".
- A press on the page in Notes mode lets go of keyboard focus on an editor
  control, as Inspect does, so Space and Delete no longer press the toolbar
  button clicked before it.
- A note records the canvas width it was written at, and the brief gives it the
  same "Made at 390px wide, below `md`" line an edit gets. On Angular and
  plain-CSS apps the line names the app's own nearest `min-width` edge.
- The brief's Viewport is the canvas between the editor's panels, the width the
  app's breakpoints answer to; the forensic brief adds the whole window as
  Window.
- A Done row in the Changes tab shows the agent's own note for that item after
  the word ("Done: Raised the card padding."), or the agent's summary when the
  send carried that item alone. `GET /__designlayer/changes` answers how many
  items each send carried (`items`).
- A click on a number field's label puts the caret in the field; a scrub starts
  after 3px of travel, so a wobble while clicking no longer files a change. A
  field that refuses what was typed shakes once.
- Typing `1.5rem` or `2em` in Font size, Line height or Letter spacing writes
  the px it stands for, not 1.5px.
- Under Auto spacing the alignment pad marks the whole row (or column) the
  children sit on. The pad is one Tab stop; the arrow keys move the choice.
- A raw value in a token field reads at full ink; only "—" and "Mixed" stay
  grey.
- The Design tab writes what CSS has and shows only that. Alignment on one
  selected child places that child: the cross axis writes `align-self` on it
  instead of the parent's `align-items`, a grid child writes its own
  `justify-self` and `align-self`, and only a flex line's main axis still moves
  every child. Position shows an absolutely positioned element's own two
  offsets (R and T for a badge pinned to a corner), Rotation on elements
  already turned or mirrored and on images and vectors, and nothing for a
  paragraph in normal flow; the tab no longer rebuilds on page scroll.
- Typography's text alignment is one rail with Left, Center, Right and
  Justify; Type settings opens Decoration and Case.
- W reads Fill for a block that spans its container and for a stretching grid
  item; images, icons and form controls read Hug; an absolute element reads
  Hug and is captioned Dimensions.
- Auto layout on an inline box writes `inline-flex` (or `inline-grid`), and
  removing it writes `inline-block`. A typed font keeps the generic fallback
  its stack ended on (`Inter, sans-serif`).
- Selection colors no longer repeats a single element's own Fill and Stroke.
  Flow's first option is named "No auto layout" (was "Freeform"), and the
  Appearance eye is named "Hide, keep its space".
- A raw color reads one way everywhere in the Design tab (`2F56C4`); Fill
  printed `#2f56c4` beside Selection colors' `2F56C4`. At the 200px inspector
  a Gap field and a paint row's matching color show their whole value: the
  token hexagon gives way at rest, and the dotted underline marks the match
  as it does at every width.
- A design token named by a bare number reads by its variable's name: with
  tokens `--space-1` to `--space-8`, a drag that snaps to `--space-6` shows
  `space-6` in its badge and "Change the left padding to space-6 (was 20px)"
  in the Changes row, where both said 6 and read as six pixels. A Spacing box
  side bound to it still shows 6 on its chip, and its tooltip says
  "space-6 (24px)".
- A canvas drag, an arrow-key nudge and a west or north resize move an
  absolutely positioned element by its own offsets, the ones its Position row
  shows, not by a `transform`, so the row reads the moved numbers and the note
  says "Change the left offset to 64px (was 40px)". Position reads the side a
  stylesheet rule sets (R for a badge pinned with `right: -8px`; Firefox still
  sees only inline values and utility classes). A resize from the far side of
  a box held by its end side keeps that end still, and a box turned or flipped
  with `rotate` or `scale` follows the pointer while it is dragged. An element
  with no positioned parent that sets no offset on an axis still moves by
  `translate`, and its Position row shows its left and top as the page has
  them: the editor's rulers and panels were inside those numbers.
- Each **Send to agent** starts a new session of the agent, so every task
  begins with a clean context; an answer to the agent's question still goes on
  in the session that asked.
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

- **Stop** and **Undo** say what they do. Stop's tooltip says files already
  changed stay changed and Undo can put them back; Undo's says it puts back
  every file changed during the run, your own saves meanwhile included, and
  deletes files created during it. A stopped card says how many files the run
  changed, or "Changed no files before it stopped."
- Notes belong to the project folder, not the address. A dev server moved to
  another port keeps its notes, and another folder on the old port no longer
  opens with them. Notes filed under the old address are copied over once.
- Notes say more about where to change. A source path read from the component
  stack that nothing checked says "not checked"; when two or more design
  tokens have the new value, the brief names all of them and picks none; an
  edit on a component rendered in several places says how many and where to
  change only this use; an edit made below a breakpoint names the width and
  the breakpoint.
- The **Working** sweep on a row is a light pass of the row's own ink rather
  than a grey block. The **Agent may** hint says "The agent’s own settings
  win: a step they already allow never asks here."
- The Mac app: an archived app's tab is muted and no longer struck through
  (the strike means its editor stopped). The menus say **Rename app…** and
  **Archive app**, on the tab and in Home's row menu.
- The start screen gives each editor it starts its own token, bound to that
  editor's project folder, and keeps them in `hub-tokens.json` (mode 0600), so
  editors relay again after the start screen restarts. It records each dev
  server it started whose editor died without stopping it, so **Stop** or
  **Archive app** stops that server, and never one DesignLayer did not start.
- A note's pin sits in the gutter left of its element, centred on its first
  line, instead of on the element's first letters. The gutter ends at the
  element to its left or the edge of the card it sits in, so a pin never
  lands on a neighbour; with no room it takes the element's outside top-left
  corner, moved into what gutter there is, and more pins fan right along its
  top. A row of pins rises only while it stays clear of what sits above, so a
  third pin on a narrow button under a nav goes on along the button's top
  instead of onto a nav link. Pins never go under either panel, and mirror in
  right-to-left text.
- While the run card asks, the question shows once, right under **Asking**:
  the "Changed no files" line steps aside, and the open log leaves out the
  agent's closing "Question:" line.
- The working pin's turning arc has one 1px light edge on its outer side, and
  every pin disc has a 1px light ring, so both show over an indigo element.
- The Mac app's desk and the start screen follow the Mac's light or dark
  appearance, and so does the editor in a desk tab until you press its theme
  button there, from its first paint on.
- **Archive app** from a tab's menu says "Archived {name}. Its dev server
  still runs on localhost:{port}." when something DesignLayer did not start
  keeps the app up. The archive no longer waits for a full port scan, and when
  Home is slow to answer the tab says "Home did not answer in time. Check Home
  to see whether {name} is archived." instead of "Could not archive". When
  Home refused the connection it still says "Home is not answering yet. Try
  again in a moment."
- In the Mac app, a toast with **Undo** keeps its place over a newer plain
  toast from Home or the desk, and the plain one shows when the Undo goes.
  A toast that waited never stays lost behind an Undo already gone.
- Home's tab in the Mac app has no close mark; its menu, ⌘W and a middle
  click still close it.
- In a coding agent's panel, the editor opens in the agent's light or dark
  theme until you press the theme button there. The theme choice is kept per
  place: a browser tab, a Mac app tab and an agent's panel each keep their own,
  and a browser tab opens as it did before.
- Escape no longer hides the editor: it closes what is open, then clears the
  selection. ⌘., `\` and **Hide editor** still hide it.
- A send over MCP says "Delivered to your agent — it was waiting." or
  "Queued. Your agent picks this up the next time it checks for new notes.",
  and a **New chat** send says "chat", never "session", and no longer names
  the `wait_for_change` tool.
- A Changes row whose change landed before its run stopped says **Done**; the
  run card says "before it stopped", and the row's tooltip keeps it.

### Removed

- From the Design tab: the Padding row, its Individual padding toggle and the
  margin and padding token rows (the Spacing box replaces them); the Position
  section's Arrange row (⌥⌘] ⌘] ⌘[ ⌥⌘[, the canvas menu and a drag in Layers
  keep the four moves), its X and Y readout (the rulers give page
  coordinates), the six disabled align buttons and "Make parent auto layout"
  (⇧Enter, then ⇧A); Typography's vertical text alignment rail and Justify
  row; the browser's color input; and the text color row's eye, which wrote
  `color: transparent` (hide an element with Appearance's eye or ⇧⌘H). Nine
  glyphs went with them (PadHorizontal, PadVertical, four Arrange marks,
  TextAlignTop, TextAlignMiddle, TextAlignBottom).
- Five glyphs no control drew (ArrowDownToLine, Ban, FlowWrap, Minimize,
  Sparkles), the unreachable `theme.toggle` command, two uncalled functions
  (`runOf`, `askSiblings`) with the lost-reply path only `askSiblings` used,
  and `tools/acp-smoke.mjs`, which repeated `tools/agent-run-smoke.mjs --agent
  cloudcode`.
- The Code tab (Copy as code stays in the layer header), the component insert
  from the Libraries section, the routes `/source/insert`, `/source/remove` and
  `/angular/apply`, the `tailwind.version` and `app.openQuery` config keys, and
  twelve one-off review tools under `tools/`.
- The vendor engine no longer writes source: its socket refuses `commitBatch`,
  `updateProperty`, `updateProperties`, `updateText`, `reorder`, `undo` and
  `revertChanges` from any client, and `getSiblings` is answered by
  DesignLayer's own parser, so jscodeshift never loads. Eight dead overlay
  splices went with it, and `chrome.dockedPanel` keeps only `offsetVar` (the
  width variable and the panel geometry keys did nothing visible; a config that
  still sets them gets one line at start naming them). `fileStat` and
  `discoverFile` pass the same source gate as `getSiblings`, and a
  `discoverFile` name must be a plain identifier.

### Fixed

- The Mac app shows one toast at a time: a toast from the desk and one from
  the Home tab in front no longer overlap, and two shown at once no longer
  both vanish; the newer replaces the older, except that a toast with
  **Undo** keeps its place over a newer one with nothing to press, which
  shows when the Undo goes.
- In the Mac app, Home's lists follow an **Archive app**, its **Undo**, a
  **Restore** or a rename done from a tab's menu in the same or another window.
  Home kept such an app under Running apps until it acted itself.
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
