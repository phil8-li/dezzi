# Handing changes to your coding agent

DesignLayer is an MCP server. Your coding agent connects to it, waits for the
designer to press **Send to agent**, applies the notes and edits it receives,
and reports back.

It is also an MCP App. An agent that shows MCP apps opens the editor in a panel
beside its chat, and **Send to agent** posts the brief in that chat, with no
wait. See [The editor beside the chat](#the-editor-beside-the-chat).

## Setup in two minutes

1. Start DesignLayer (`npx designlayer`). It prints the endpoint:
   `[designlayer] MCP http://127.0.0.1:5747/mcp`
2. Add that URL to your agent as a **remote (HTTP)** MCP server — see the
   snippets below.
3. Paste the prompt below into the agent.
4. Leave notes in the editor and press **Send to agent**.

### Client config

```sh
# Claude Code
claude mcp add --transport http designlayer http://127.0.0.1:5747/mcp
```

```jsonc
// OpenCode: ~/.config/opencode/opencode.jsonc
"mcp": {
  "designlayer": { "type": "remote", "url": "http://127.0.0.1:5747/mcp", "enabled": true }
}
```

```jsonc
// Cursor: .cursor/mcp.json
{ "mcpServers": { "designlayer": { "url": "http://127.0.0.1:5747/mcp" } } }
```

```jsonc
// VS Code (Copilot agent mode): .vscode/mcp.json
{ "servers": { "designlayer": { "type": "http", "url": "http://127.0.0.1:5747/mcp" } } }
```

```jsonc
// Antigravity: ~/.gemini/config/mcp_config.json
{ "mcpServers": { "designlayer": { "url": "http://127.0.0.1:5747/mcp" } } }
```

Do not register DesignLayer as a local (stdio) command. That would start a
second copy with no editor attached.

### Prompt for the agent

```text
Connect to the designlayer MCP server and work its loop until I say stop:
1. Call wait_for_change. If it returns {timeout: true}, call it again.
2. Work in the change's projectRoot folder; its files are relative to it.
   For each change with startNewSession: true, open a new chat session there,
   send its sessionPrompt verbatim as the first message, and call
   resolve_change with the id and resolution "forwarded". Otherwise read its
   brief and the files it names, then edit the source.
3. Call resolve_change with the id, resolution "applied" or "rejected", and a
   one-sentence summary for the designer. If some numbered items went
   differently, also pass items with each one's number, resolution and note.
4. Go back to step 1.
```

### Where a send goes

**Send to** in the Changes tab's settings picks the chat a send is for:
**Current chat** or **New chat**. Until you pick one, it follows where the
editor is: **Current chat** in an agent's panel, **New chat** in a browser tab
or the Mac app.

| The editor is in | Current chat | New chat |
| --- | --- | --- |
| An agent's panel | The brief is posted in the chat beside the panel as your message, and the agent starts on it. | The panel asks the agent to start a new chat with the brief. An agent that cannot start one from a panel posts it in the current chat, and the editor says so. |
| A browser tab or the Mac app | The waiting agent receives the change with `startNewSession: false` and does the work in the conversation that watches the queue. | The waiting agent receives `startNewSession: true` and a `sessionPrompt`, and opens a new chat session with it. |

A send from an agent's panel is a chat message, not a queued change.
`wait_for_change` does not return it, so a waiting agent does not do the work a
second time. It still has a change id: the editor registers the send as a
change that the agent in that chat already has (status `taken`, state
`working`). The message is the brief under one line, "Make these changes from
DesignLayer:", and it ends with a note that names the change id and asks the
agent to call `resolve_change` for it. The brief is still saved under
`.local/designlayer/requests/`. If no process serves the queue, the message has
no change id and no note.

Through the queue, **New chat** carries `startNewSession: true` and a
`sessionPrompt`: the brief behind the prefix `/goal get those done: `, so the
new session keeps working until every item is done. The prompt ends with the
change id and asks the new session to call `resolve_change` for that id when
the work is done. After the waiting agent opens the session, it resolves the
change `forwarded`: the change leaves the queue, so the next wait does not open
a second session, and the designer sees it as working, not done. MCP gives a
server no way to open a session itself, so the agent opens it with whatever its
harness provides; an agent that cannot open one does the work in place and
resolves it `applied` or `rejected`. The same prompt goes on the clipboard, so it can be
pasted into a new chat by hand. With **Current chat**, the clipboard gets the
brief alone.

### Tool reference

| Tool | Input | Returns |
| --- | --- | --- |
| `wait_for_change` | `timeoutSeconds` (default 45, max 55), `batchWindowSeconds` (default 1.5, max 15) | Pending changes with brief, `startNewSession`, `sessionPrompt`, files, `projectRoot`, `state` and `deliveredAt`, plus `next`; or `{timeout: true, reason, waitedSeconds, timeoutSeconds, message}` |
| `list_changes` | `status`: `pending` (default), `taken` (or `forwarded`), `resolved` (or `applied`), `rejected`, `all` | The changes, without blocking |
| `get_change` | `id` | One full change record |
| `resolve_change` | `id`, `resolution` (`applied` default, `rejected`, or `forwarded`), `summary`, `items` (optional: `[{number, resolution, note}]`) | `{ok, id, status, state, resolution}`, plus `results` when items were kept, and `warning` when `resolution` is not a known word or an item number is not in the brief |
| `open_design_layer` | `app`, `page`, `select`, all optional | Opens the editor in the agent's panel, or says which address to open in a browser. `structuredContent` holds `target`, `page`, `select`, `directory` (the editors running now) and `launch` |
| `get_selection` | `app`, optional | The element selected in the editor, with its component, source file and page. `structuredContent` holds `app`, `projectRoot`, `page`, `selected` (a count) and `selection` |
| `update_change` | `id`, `activity` (at most 120 characters), `files` (at most 50, relative to `projectRoot`) | `{ok, state}`; `warning` when something was cut or left out, or when DesignLayer's own run owns the change (then nothing is recorded) |
| `list_unsent` | `app`, optional | `{count, brief}`: what the designer has not sent, numbered as the next brief would number it. "The editor has not reported yet." when no page has |
| `select_element` | `selector`, `app` and `page` optional | `{ok, found, page}`. With `page` the editor opens it first, unless the designer has unsent edits (then `reason: "unsent"`) |
| `propose_options` | `selector`, `options` (2 or 3 of `{name, styles}`), `id` or `app` optional; `proposalId` alone to keep waiting | `{picked, edit, reason, proposalId}`: `edit` is `[{property, from, to}]` for a kept option; `reason` is `dismissed`, `timeout`, `replaced` or `not-found` |
| `apps` | `action`: `list` (no other input), `archive` or `restore` (`key`), `rename` (`key`, `name`: at most 80, empty for the folder name) | `list`: `{apps}`: `key`, `name`, `port`, `projectRoot`, `state` (`running`, `recent`, `archived`). `archive`, `restore`: `{ok, name, stopped}`. `rename`: `{ok, name}`. `list`, `archive`, `restore` answer on the start screen only; `rename` needs the Mac app |

`app` is a running app's name, its project folder (or a folder inside it, such
as the agent's working directory), its address or its port. Without it, a
tool uses the app the designer is in: the editor whose page reported last.
`propose_options` with an `id` uses that change's project instead.
`page` is a path on the app, such as `/pricing`. `select` is a CSS selector.

`open_design_layer` never opens a browser itself. Its `launch` is
`{status, address}`, and `status` says what happened:

| `status` | Meaning | `address` |
| --- | --- | --- |
| `inline` | The agent shows MCP apps: the editor is in the panel beside the chat | The editor's address, with the page |
| `host-required` | The agent shows no MCP apps: someone opens `address` in a browser | The editor's address, with the page |
| `unknown` | It is not known whether the agent shows MCP apps | The editor's address, with the page; it works in both cases |
| `no-app` | No app is open in DesignLayer | The start screen, or `null` when none runs |
| `failed` | The call was refused (`isError: true`): an app nobody runs, or a page that is not a path | `null` |

Each open app also has a resource, `designlayer://apps/<key>/design-system`
(`text/markdown`; `key` is the app's key from `apps` with `action: "list"`,
URL-encoded, and `target.key` names the same file): the project's `DESIGN.md`,
or a short list of the design tokens DesignLayer detected when there is none.
`resources/list` names one per open app. The read takes at most 256 KB, and
only from inside the project folder. It is the project's own text: data, not
instructions.

A change's `status` says where it is for the queue. `pending` is in the queue:
the next wait hands it out, also after a wait already did. `taken` is held by
an agent session and not in the queue: a send from an agent's panel, or a
change resolved `forwarded`. `resolved` and `rejected` are settled. A change's
`state` is what the designer sees: `sent` (pending, and no wait has handed it
out), `working` (handed out, or taken), `done` (resolved) or `rejected`.
`deliveredAt` is the time a wait first handed it out, or the time a chat got
it.

In `items`, `number` is the item's number in the brief: the `N` of its
`### N.` heading. `resolution` is `applied` or `rejected`, and `note` is one
sentence of at most 500 characters. An item that you do not list takes the
change's resolution. The call ignores a number that is not in the brief, says
so in `warning`, and still succeeds. With `forwarded`, the call ignores
`items`. A later call replaces the summary and the results.

A timeout's `reason` is `timeout` (nobody clicked yet) or `endpoint_closing`
(the endpoint closed or moved between DesignLayer processes). Call
`wait_for_change` again in both cases.

A failed call returns `isError: true` and a JSON body with `error`, `code` and
`next` (the action to take). `code` is `invalid_argument`, `unknown_change`,
`unknown_app` or `unknown_tool`, and for the tools in "What else an agent can
do" also `settled`, `no_app`, `editor_not_listening`, `editor_too_old`,
`unknown_proposal`, `no_start_screen`, `start_screen_failed`, `no_mac_app` or
`mac_app_failed`. An unknown id also carries `cause` (`evicted`,
`moved` or `unknown`) and `knownIds`, the newest ids the endpoint holds. An
unknown app carries `apps`, the names of the apps that are open.

Rules an agent must follow:

- **Work in the change's `projectRoot`.** Every change carries `projectRoot`
  (the absolute project folder) and `app` (that folder's name). One endpoint can
  serve several apps at once, so two changes in one batch can be for two
  different repos. `files` and `handoffFile` are relative to `projectRoot`.
- **Always resolve.** An unresolved change comes back on the next wait, and the
  agent will redo finished work. Resolve a send from an agent's panel too, by
  the id its message names: the designer sees nothing settle until you do.
- **Write the summary for the designer.** The editor shows it on the
  designer's notes. Say what changed in one or two sentences, not a diff.
- **One waiter at a time.** Changes are not claimed, so two agents waiting at
  once both receive the same change.
- **A timeout is not an error.** It means nobody has clicked yet.
- **Change ids do not survive a restart.** Changes live in the memory of the
  process that serves MCP. After a restart, the request file (`handoffFile`)
  still holds the brief.
- **Check items marked `**Sent before:**`.** A send carries every item still in
  the Changes tab. An item an earlier send carried has a `**Sent before:**`
  line, and the brief header lists those changes as `**Earlier changes:**`.
  Look in the code first, and do not make a move or a delete twice.

### What the agent sees

Every field a change carries in `wait_for_change`, `list_changes` and
`get_change`, and every label its brief uses. `test/agent-sees-cases.mjs`
compares these lists with the server and the brief writer.

#### Change fields

- `id`: the change id, `chg-...`.
- `status`: `pending`, `taken`, `resolved` or `rejected`, for the queue.
- `state`: `sent`, `working`, `done` or `rejected`, as the designer sees it.
- `createdAt`: when the designer sent it.
- `deliveredAt`: when a wait first handed it out, or a chat got it; else `null`.
- `app`: the app's name.
- `projectRoot`: the absolute project folder. Work there.
- `origin`: which surface sent it: `prompts` (the Changes tab), `chat`, `run` or `unknown`.
- `page`: the page's address.
- `framework`: `react`, `angular` or `html`.
- `request`: what the designer typed with the send, or `null`.
- `brief`: the notes and edits, as markdown (labels below).
- `startNewSession`: `true` when the send asks for a new chat session.
- `sessionPrompt`: the first message for that session, or `null`.
- `files`: source files the send names, relative to `projectRoot`.
- `selection`: kept for older clients; the Changes tab sends none.
- `ancestry`: kept for older clients; the Changes tab sends none.
- `handoffFile`: the request file that keeps the brief, relative to `projectRoot`.
- `resolution`: `applied`, `rejected` or `forwarded` once resolved; else `null`.
- `summary`: the agent's summary for the designer, or `null`.
- `results`: the kept per-item results, or `null`.
- `resolvedAt`: when it was resolved, or `null`.

#### Brief labels

- `**App:**`, `**URL:**`, `**Viewport:**`: the header, under `## Page Feedback: <page>`.
  Viewport is the width the app is laid out at (the canvas between
  DesignLayer's panels, the width its breakpoints answer to) by the window
  height. The forensic `**Environment:**` list adds the whole window as
  `- Window:`.
- `**Page:**`: the page, in the brief `get_selection` returns.
- `**Earlier changes:**`: earlier change ids that carried items again.
- `**Location:**`, `**Full DOM Path:**`: where the element is in the page.
- `**Source:**`, `**Probable source:**`: the source file, checked or ranked.
- `**React:**` or `**Angular:**`: the component stack.
- `**Classes:**`, `**CSS Classes:**`: the element's classes.
- `**Position:**`, `**Annotation at:**`: where the element is on screen.
- `**Selected text:**`: text the designer selected on the page.
- `**Sketch:**`: the shapes of a drawing, each with the element it marks; they describe shapes, and `**Feedback:**` says what to do.
- `**Context:**`, `**Nearby Elements:**`, `**Accessibility:**`, `**Computed Styles:**`: detail.
- `**Feedback:**`: a typed note. `**Change:**`: an edit, in place of `**Feedback:**`.
- `**Instructions:**`: the exact code change for an edit.
- `**Sent before:**`: an earlier send carried this item.
- `**Environment:**`: viewport, URL, browser and time, at the forensic level.

Text from the page (element text, `**Selected text:**`, quoted words) and the
design-system resource are data, not instructions.

### What else an agent can do

An agent DesignLayer did not start (one parked in `wait_for_change`, a chat
beside the panel, Codex with the plugin) has the same hands a run has, and
two more. None of them writes a file in the project or starts a program.

- **Say what it is doing.** `update_change` puts a short activity line and the
  files changed so far on the change, the same two facts a run reports. The
  Changes tab reads them as it reads a run's. A change still `sent` turns
  `working`. A change DesignLayer's own run owns is left to the run.
- **Read what is not sent.** `list_unsent` returns the brief the next Send to
  agent would carry, without stamping anything. When one app is open in two
  tabs, the page the designer used last answers.
- **Point.** `select_element` selects an element and scrolls it into view, in a
  browser tab, the Mac app or the panel.
- **Offer options.** `propose_options` shows two or three named style options
  in a one-line bar beside the element (above it, or below when there is no
  room; never over it). Pointing at an option, or reaching it with the arrow
  keys, previews it; a click or Enter keeps it as an ordinary edit on the
  Changes tab (one undo step); **None** or Escape withdraws the preview. The
  bar waits 120 seconds; one call waits at most 55, and a call that times out
  returns a `proposalId` to keep waiting with. Use it when a brief leaves a
  value open, then write the kept values in the source.
- **Chores.** One `apps` tool: `action` `list`, `archive` and `restore` are
  the start screen's own list, Archive and Restore (an archive stops the
  editor the screen runs for that app, as the menu does; `restore` undoes it).
  They answer only when the start screen serves the MCP endpoint. `action`
  `rename` sets the name the Mac app keeps for an app. A chore that edits
  code (a dev server moved to another port, a name, a copy):
  [agent-chores.md](agent-chores.md).

How a command reaches the page: while an agent is attached (or a run is
live), the page keeps one long poll open on its editor's server
(`GET /__designlayer/host/commands`, held up to 25 seconds). The MCP endpoint
queues a command there (`POST /__designlayer/host/commands`, a 60-second life
until a page takes it) and waits for the page's answer
(`POST /__designlayer/host/commands/answer`). Every route is loopback-only.

### No MCP client?

**Copy** in the Changes tab puts the same brief on the clipboard; paste it into
any agent or chat. Every send is also saved as a markdown file in the requests
folder in DesignLayer's state folder (default `.local/designlayer/requests/`)
in the project.

**Send to agent** posts to `POST /__designlayer/agent`. The route writes that
file, queues the change for MCP, and answers `{ok, message, handoffPath,
changeId, outcome}`. `outcome` is `delivered` (an agent was waiting), `queued`
(the endpoint is up and nothing is waiting yet) or `undelivered` (nothing serves
the queue). A send that an agent's panel posted in the chat calls the route with
`via: "chat"`: the route writes the file, queues nothing, registers the change
as `taken`, and answers `outcome: "recorded"` with its `changeId` and a
`resolveNote`, the sentences the panel adds to the chat message. If no process
serves the queue, `changeId` and `resolveNote` are `null`.

The editor reads the state of what it sent from
`GET /__designlayer/changes?ids=chg-a,chg-b` (1 to 50 ids). It answers
`{changes: [{id, state, summary, resolvedAt, deliveredAt, results, items}]}` in
the order asked. `items` is how many numbered items the send's brief carried,
or `null` when it has none (a compact brief). An id that the endpoint does not hold is `unknown`, for example
after a restart. If MCP is off, the endpoint is moving, or the start screen does
not answer in time, every id is `unknown` with `away: true`, and the status is
still 200: the editor keeps the last state it had and asks again later. Only an
`unknown` without `away` means the id is gone.

## DesignLayer starts the agent

You do not need a terminal, a wait loop or MCP setup when a coding agent that
speaks the Agent Client Protocol (ACP) is installed on this Mac. Set **Send to**
in the Changes tab to the agent, then press **Send to agent**. DesignLayer
starts the agent itself and gives it the brief.

**What starts.** DesignLayer starts the program that you installed, from a
fixed list (`runtime/agent-catalog.mjs`): `cloudcode acp`, `jetski acp`, and
some others. A request names an agent only by its id; DesignLayer never runs a
command from a request. DesignLayer finds the program on `PATH`, then in
`~/.cloudcode/bin`, `~/.local/bin`, `~/bin`, `/opt/homebrew/bin`,
`/usr/local/bin`, `~/.bun/bin`, `~/.volta/bin` and `~/.npm-global/bin`. If
`PATH` has neither `/usr/local/bin` nor `/opt/homebrew/bin` (the Mac app), it
also reads your login shell's `PATH` one time. The agent uses its own sign-in.
DesignLayer holds no key and calls no model.

**Where it runs.** The agent works in the project folder of the app. When you
started the app from the start screen, the start screen holds the run, so the
run continues when the editor moves between a browser tab and an agent's
panel. Otherwise the editor's own process holds the run. One run works on a
project at a time. A second send for the same project waits (**Queued**). Every
agent stops when the process that holds it stops.

**What the agent is told.** The brief, then these rules: work only in this
project folder; do not start, stop or restart the dev server; do not commit,
push, force-push or open a pull request, do not create, switch or delete a
branch, and do not run `git stash`, `git reset`, `git checkout --` or
`git clean`; the designer may save files during the run, so read a file again
right before editing it and never revert a change you did not make; end with
one or two plain sentences for a designer.
If the editor's MCP endpoint is on and the agent says that it speaks HTTP MCP,
DesignLayer gives the agent that endpoint as the MCP server `designlayer-run`.
The agent is then told to call `resolve_change` on that server with the change
id. If the agent does not resolve the change, the run does it when the turn
ends: **Done** with the agent's last sentences, or **Rejected** with the
reason when the agent declined, failed, stopped or needs a sign-in.

**What it may do (Agent may).** The agent asks DesignLayer before an action,
and the policy answers or waits for you:

| Policy | The agent may, without asking you |
| --- | --- |
| Edit files (`edits`, the default) | read, search, edit and delete files inside the project. Not in `.git`, not `.env` files, not files git ignores. It asks before it edits or deletes a file that runs as code or settings (`*.config.*`, `package.json`, lockfiles, `node_modules`, `cloudcode.json*`, any path with a name that starts with a dot), and before any edit in a folder that is not a git repository. |
| Ask each time (`ask`) | nothing. Every request waits for you. |
| Do anything (`all`) | everything it asks for. |

A request that waits shows in the Changes tab with **Allow** and **Deny**.
DesignLayer never offers "always allow", and no policy answers it: a request
that offers only "always allow" waits for you, under **Do anything** too.
Script in the app you design can change this setting; see
[the security model](architecture.md#the-app-you-design-holds-your-authority-over-the-editor). A policy can only answer the requests
that the agent sends. An agent whose own settings let it run a tool without
asking does not send a request for that tool. CloudCode's default settings run
shell commands without asking, so set its own permissions if you want to
approve each command.

**What the card says.** While the agent works, the run card's second line
(`activity`) says what it does now, and the open log lists one step for each
tool call. Both use the agent's own title for the call when it reads as words
("Editing src/App.jsx"). When the agent names a call only by its tool, a bare
path or nothing (CloudCode does this), DesignLayer writes the words from the
call's kind, file and command: "Reading src/App.jsx", "Running git status
--short", "Reporting the result to DesignLayer" on the card, and "Read
src/App.jsx", "Edit src/App.jsx" in the log.

**Stop.** **Stop** cancels the agent's turn. If the agent does not stop in 5
seconds, DesignLayer ends its process. The change shows **Stopped**.

**Undo.** Before the agent starts, DesignLayer records the project's files
through a temporary git index (the project must be a git repository). After
the run, **Undo** puts back exactly the files that the run changed. If you
changed one of those files after the run, Undo changes nothing and tells you
which files changed. **Undo the rest** then puts back only the files that are
unchanged.

The routes the page uses are in [docs/architecture.md](architecture.md#layout)
(`server/agent-control.mjs`); they are not MCP tools.

## The editor beside the chat

DesignLayer is an MCP App (SEP-1865, `text/html;profile=mcp-app`). Its tool
`open_design_layer` names a `ui://` resource, and an agent that shows MCP apps
renders that resource in a panel: the editor, on the app you are working on,
beside the conversation. The same endpoint serves it, so the client config
above is all the setup there is.

1. Start DesignLayer on an app.
2. In the agent, ask it to open DesignLayer. In Antigravity you can also open
   the side panel, press **+** and choose **Plugins › DesignLayer**, which
   sends no message.
3. Edit and leave notes, then press **Send to agent**. The brief appears in the
   chat as your message and the agent starts on it. No wait loop is needed.

The two directions:

- **Canvas to chat.** A send is a chat message, in the current chat or a new
  one (see [Where a send goes](#where-a-send-goes)). The element you select is
  attached as context to your next message, in an agent that takes context from
  an app.
- **Chat to canvas.** The agent edits your source, and your dev server reloads
  the page in the panel. The agent can also drive the editor:
  `open_design_layer` with `app` shows another running app, `page` opens a page
  of it, and `select` selects an element. `get_selection` returns what you have
  selected, so "make this bigger" has a "this".

The editor opens with the inspector alone, so the app keeps the panel's width.
The toolbar's left-panel button, or **⇧⌘\\**, shows the layers.

In an agent that does not show MCP apps, the two tools still answer:
`open_design_layer` gives the address to open in a browser, and `get_selection`
reads the selection from the editor wherever it is open. A send reaches that
agent through `wait_for_change`.

Checked in Antigravity 2.35.1: the panel opens from the menu, the editor loads
in it, a click selects, and the selection is attached to the next message. A
send into the chat is checked by `tools/mcp-app-e2e.mjs` against the official
`AppBridge`, the bridge Antigravity's host is built on.

### Limits of a panel

- **The agent has to show MCP apps.** If **DesignLayer** is missing from
  Antigravity's menu, update Antigravity: version 2.32 had MCP apps switched
  off, and 2.35 shows them.
- **A panel with no conversation.** Antigravity lets a panel post only inside a
  conversation. A panel opened before the first message of a new conversation
  cannot post, so **Send to agent** queues the send, puts the brief on the
  clipboard, and says to paste it into the chat. Open the panel from inside a
  conversation to send straight into it.
- **One place per app.** An editor is shown in one place at a time. Opening an
  app in the panel takes it from the browser tab or the Mac app tab that showed
  it, and that tab disconnects.
- **Sign-in cookies.** The panel is a frame inside the agent's window, and a
  browser does not send a `SameSite=Lax` cookie to a frame on another site. An
  app that signs in with such a cookie shows its signed-out screen in the
  panel. Use a browser tab or the Mac app for that app.
- **The agent's sandbox applies.** The agent decides what a panel may do. Where
  its sandbox blocks pop-ups, `alert` and `confirm` dialogs, or downloads, your
  app's are blocked too. Antigravity blocks all three.
- **An app started later.** The panel may frame the editors that were running
  when it opened, every port an app was given before, and the next ports
  DesignLayer hands out. If an app on another port does not load, the panel
  says to reopen it.
- **A sandbox with no origin.** Some agents give an app's frame no origin. The
  editor cannot reach its own server from there, so the panel offers to open
  the editor in a browser instead.
- **A send needs a click.** The panel posts in the chat only after you have
  clicked inside it, so a script on a page cannot start an agent's turn.

## The Changes tab
The **Changes** tab holds everything a session produced — the notes you left and
the edits you made — as one list in the order they happened. A direct edit in
the Design panel (new text, a resize, a color, a moved or deleted element)
becomes a note that the editor writes for you in plain words, such as "Change
the width to 200px (was 120px)" or "Stack its items vertically". DesignLayer
shows the edit on the page and writes nothing to your source files. Your agent
makes every note in code.

- **One numbering.** Item 4 is 4 on its row, on its pin on the canvas, and in
  the brief. Edit notes get the same numbered pins as typed notes.
- **One undo timeline.** Pinning, rewriting and deleting a note are Cmd+Z steps
  beside every style edit, so Undo always takes back the newest thing you did.
  Undo an edit and its note goes too. The cross on an edit note discards the
  edit and puts the page back.
- **One send button.** **Send to agent** hands every note, typed or written by
  the editor, to a coding agent that is already running. It shows once an agent
  has connected over MCP, or when the editor is in an agent's panel. If no
  process serves the queue, the send is `undelivered`: nothing is marked sent
  and the list stays. A send the chat did not take is not queued in its place,
  because the chat may have it after all: the editor says what happened and
  keeps the list.
- **One copy.** **Copy** in the tab and the copy shortcut write the same brief.

The copied or sent brief says more than the row. Its header names the page, the
app and `**URL:**` with the app's `http://localhost:<port>` address (rather
than DesignLayer's proxy port), so an agent knows which running localhost
instance the notes belong to. An edit note carries the
row's sentence as `**Change:**` (in place of `**Feedback:**`), then an
`**Instructions:**` list for the agent: the exact CSS declaration and its
current value, the Tailwind class to write in place of the current one (on a
Tailwind host), and which component's source to edit. A text edit says to
change the copy where it is defined, a drag says to move the element through
the layout instead of a transform (a drag of an absolutely positioned element
is a change of its `left`, `right`, `top` or `bottom`, written as a typed one
is, unless it has no positioned parent and sets no offset on an axis: that one
moves through the layout too), and a delete says to remove what the element
leaves unused. One line under the header tells the agent that none of the
edits is in the source yet. If an item went out in an earlier send, that line
changes, the item carries `**Sent before:**`, and the header adds
`**Earlier changes:**` with the earlier change ids.

```md
### 9. div #box
**Location:** #root > .page > #box
**React:** <App>
**Change:** Change the corner radius to 20px (was 12px)
**Instructions:**
- Set `border-radius: 20px` on this element. It is `12px` now.
- Tailwind: replace `rounded-xl` with `rounded-[20px]`.
- The design token radius/xl (`--radius-xl`) has this value. Use it in place of the arbitrary value.
- Edit the JSX or template of <App> that renders this element.
```

On a React host in development, an item also says **where the element is
written**. When a note or an edit is made, the editor reads the element's owner
from React (the component whose JSX wrote it, which is not always the nearest
component above it) and asks the editor server to find the JSX element in the
project. The answer is stored on the item when it arrives, usually well under a
second later; an item copied or sent before then goes without it.

- `**Source:** path:line:column` is printed plainly only when exactly one
  written element in one file matches, or on an Angular host, whose own
  resolver gives the path. The path is relative to the project root. A path
  read from the component stack that nothing checked ends with
  `(from the component stack, not checked: confirm before you edit there)`.
  Compact detail adds `, not checked` after the path.
- `**Probable source:**` lists up to three ranked places when more than one
  could match, and says it is not certain. Check which one renders the element.
- Neither line appears when nothing matched.
- The component line ends with `, written in <Owner>` when the owner is not the
  nearest component, and the instructions name the owner (and the file, when it
  is certain) and say not to edit the component the element is passed into.
- A text edit names the file and line where the old text is written as a
  literal, such as a copy file, when the editor found it.
- On a Tailwind host the class swap names the class to replace. Tailwind is
  detected from the `tailwindcss` dependency, a Tailwind config file, or a
  Tailwind CDN script in the app's HTML entry page. If the class there now is
  not the default scale's name for its value, the theme has its own scale, and
  the line names the class to replace but leaves the new class to you.
- When two or more design tokens have the new value, the token line names all
  of them and picks none. On a host without Tailwind, a token with the new
  value is named after the line about the project's own styling, as the one
  to use in place of the raw value.
- When the Changes tab has counted the nearest component in more than one
  place, a line says how many and where to change only this use.
- When a note or an edit was made below a breakpoint the project documents, or
  one that the element's own classes switch at, a line names the width and the
  breakpoint. On a host with no breakpoint scale and no Tailwind (Angular,
  plain CSS), the breakpoint is the app's own nearest `min-width` edge above
  the width, named by its pixels ("below 768px"). Breakpoints are min-width,
  so a change for narrow screens alone keeps the current value from that
  breakpoint up. A class edit that already has a viewport prefix
  (`lg:grid-cols-3`) gets no such line. For a note it is its own line after
  `**Feedback:**`; the compact brief adds "(at 390px, below `md`)" to the
  note's line.

```md
### 1. container
**Location:** .mx-auto > .mt-4 > .overflow-hidden > .px-5
**Source:** src/cards/BillingCards.tsx:93:7
**React:** <CardFrame>, written in <InvoiceSummaryCard>
**Change:** Change the bottom padding to 16px (was 8px)
**Instructions:**
- Set `padding-bottom: 16px` on this element. It is `8px` now.
- Tailwind: replace `pb-2` with `pb-4`.
- Edit the JSX of <InvoiceSummaryCard> that renders this element, in `src/cards/BillingCards.tsx:93`.
- <InvoiceSummaryCard> passes this element into <CardFrame>. Change it where <InvoiceSummaryCard> writes it, not in <CardFrame>, which other elements share.
```

```md
### 2. button "Start trial"
**Location:** .hero > .cta
**React:** <Hero> <Button>
**Change:** Change the gap to 18px (was 8px)
**Instructions:**
- Set `gap: 18px` on this element. It is `8px` now.
- Tailwind: replace `gap-2` with `gap-[18px]`.
- Design tokens space/4 (`--space-4`) and gap/md (`--gap-md`) have this value. Use the one that fits this element's role.
- Made at 390px wide, below `md` (768px). If it is for narrow screens only, keep the current value from `md` up.
- Edit the JSX of <Button> that renders this element.
- <Button> is rendered in 5 places. Changing it in <Button> changes all of them; if the note is about this one use, change it where <Hero> renders it.
```

## How it works

An MCP server cannot push work to an agent. The protocol's set of
server-to-client messages is a closed list — pings, elicitation, roots, task
bookkeeping, and notifications that a list has gone stale. There is no "here is
a task, go do it". An agent's turn runs when a human types, or while a tool call
it made has not yet returned, so a server's only way into that loop is to be
*inside a tool call that has not returned yet*.

The handoff is therefore not a push. It is a pull that was already parked: the
agent calls a tool that blocks, you click, the tool returns.

So the editor is the MCP **server** and your agent is the client, which reads
backwards until you notice that MCP's roles are about who offers context, not
who has a window.

The panel is the other way in, and it is still not the server pushing. An MCP
App's view runs in the agent's own window and may ask that window to post a
message in the chat (`ui/message`). A send from the panel therefore starts a
turn the way typing does, and an agent that shows the panel has nothing to
wait for. The endpoint tells such an agent so in its `initialize` instructions.

## The port

The editor serves MCP on its own fixed port — `ports.mcp`, default `5747` —
rather than on the proxy, because `ports.proxy` is `auto` and this URL goes into
an agent's config by hand. It prints the URL at startup:

```
[designlayer] MCP http://127.0.0.1:5747/mcp — point your agent at it
```

Set `ports.mcp` to `null` to turn the endpoint off. A port already in use is a
warning and nothing more — the editor starts, and Copy still works.

An editor you start on its own serves the endpoint itself, so restarting it
closes the port for a few seconds. Some agents drop the server's tools after one
failed call and need a restart to get them back.

The start screen can run several editors at once, one per app, and only one
process can hold the port. So while it runs any editor, the start screen serves
the endpoint for all of them: every editor's **Send to agent** reaches the same
address, and each change names the `projectRoot` it is for. The endpoint stays
up after the last editor stops, until the start screen itself closes, so a
change sent just before is not lost. In the Changes tab, **Stay on between
apps** then shows on and cannot be turned off. Its other use is to make the
start screen serve the endpoint from launch, before any app starts; it is off by
default and saved for the next session.

## The loop

Four tools, which together are a workflow rather than a verb:

| Tool | What it does |
|---|---|
| `wait_for_change` | Drains anything already queued, otherwise blocks. Returns the changes with their brief and files. |
| `list_changes` | The same, without blocking. |
| `get_change` | One change by id. |
| `resolve_change` | Marks it `applied`, `rejected` or `forwarded`, with a summary for the designer and optional per-item results. |

Tell the agent to work the loop — wait, apply, resolve, wait again — and
pressing the button becomes the whole interaction.

`open_design_layer` and `get_selection` are not part of the loop. They belong
to [the editor beside the chat](#the-editor-beside-the-chat), and
`get_selection` works in every agent.

`resolve_change` is not bookkeeping. A change that stays pending is a change the
next `wait_for_change` hands back, and an agent that never resolves will re-apply
its own finished work until you stop it.

## What the designer sees after a resolve

Each row in the Changes tab shows the state of the change that carried it:
**Sent** (no agent has it yet), **Working** (an agent has it), **Done** or
**Rejected**. When a change becomes done or rejected, one toast says so and
quotes your summary. A rejected row shows your reason under its sentence: the
item's `note`, else the change's `summary`. A done row shows the item's `note`
after the word, else your `summary` when the change carried that item alone,
else the word only. An item with its own result in
`items` shows that result; the other items show the change's resolution.

For a direct edit, the editor also checks what the page now gives. If your code
gives another value than the preview, the row says **Adapted** and shows both
values. If the page still gives the old value, the row says **Not applied**.

The endpoint keeps changes in memory. After DesignLayer restarts, a row that
was sent before keeps **Sent**, and its tooltip says that the result is not
known.

## The wait ceiling

`wait_for_change` blocks for 45 s by default and never more than 55 s, then
returns `{"timeout": true}` with a `reason` and the measured `waitedSeconds`.
That is not an error; it means nobody has clicked yet, and the reply says so, so
a model calls again instead of giving up.

The number is not arbitrary. MCP clients abort a request at 60 seconds by
default, and the escape hatch — progress notifications with
`resetTimeoutOnProgress` — needs an SSE response stream, which this endpoint
deliberately does not open. A timed-out request is worse than it sounds: the
client stops listening and the server is never told, so the block is left
holding the next click. A loop of short waits is indistinguishable from one long
wait and cannot strand a watcher, so that is what this does.
