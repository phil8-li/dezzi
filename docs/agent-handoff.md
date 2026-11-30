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
   For each change with startNewSession: true, open a new chat session there and
   send its sessionPrompt verbatim as the first message. Otherwise read its brief
   and the files it names, then edit the source.
3. Call resolve_change with the id, resolution "applied" or "rejected", and a
   one-sentence summary.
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

A send from an agent's panel is a chat message, not a queued change. It has no
change id, `wait_for_change` does not return it, and there is nothing to
resolve. The message is the brief under one line, "Make these changes from
DesignLayer:". The brief is still saved under `.local/designlayer/requests/`.

Through the queue, **New chat** carries `startNewSession: true` and a
`sessionPrompt`: the brief behind the prefix `/goal get those done: `, so the
new session keeps working until every item is done. The prompt ends with the
change id and asks the new session to call `resolve_change` for that id when
the work is done. MCP gives a server no way to open a session itself, so the
agent opens it with whatever its harness provides; an agent that cannot open
one does the work in place. The same prompt goes on the clipboard, so it can be
pasted into a new chat by hand. With **Current chat**, the clipboard gets the
brief alone.

### Tool reference

| Tool | Input | Returns |
| --- | --- | --- |
| `wait_for_change` | `timeoutSeconds` (default 45, max 55), `batchWindowSeconds` (default 1.5, max 15) | Pending changes with brief, `startNewSession`, `sessionPrompt`, files and `projectRoot`, plus `next`; or `{timeout: true, reason, waitedSeconds, timeoutSeconds, message}` |
| `list_changes` | `status`: `pending` (default), `resolved` (or `applied`), `rejected`, `all` | The changes, without blocking |
| `get_change` | `id` | One full change record |
| `resolve_change` | `id`, `resolution` (`applied` default, or `rejected`), `summary` | `{ok, id, status, resolution}`, plus `warning` when `resolution` is not a known word |
| `open_design_layer` | `app`, `page`, `select`, all optional | Opens the editor in the agent's panel, or says which address to open in a browser. `structuredContent` holds `target`, `page`, `select` and `directory` (the editors running now) |
| `get_selection` | `app`, optional | The element selected in the editor, with its component, source file and page. `structuredContent` holds `app`, `projectRoot`, `page`, `selected` (a count) and `selection` |

`app` is a running app's name, its project folder (or a folder inside it, such
as the agent's working directory), its address or its port. Without it, both
tools use the app the designer is in: the editor whose page reported last.
`page` is a path on the app, such as `/pricing`. `select` is a CSS selector.

A timeout's `reason` is `timeout` (nobody clicked yet) or `endpoint_closing`
(the endpoint closed or moved between DesignLayer processes). Call
`wait_for_change` again in both cases.

A failed call returns `isError: true` and a JSON body with `error`, `code` and
`next` (the action to take). `code` is `invalid_argument`, `unknown_change`,
`unknown_app` or `unknown_tool`. An unknown id also carries `cause` (`evicted`,
`moved` or `unknown`) and `knownIds`, the newest ids the endpoint holds. An
unknown app carries `apps`, the names of the apps that are open.

Rules an agent must follow:

- **Work in the change's `projectRoot`.** Every change carries `projectRoot`
  (the absolute project folder) and `app` (that folder's name). One endpoint can
  serve several apps at once, so two changes in one batch can be for two
  different repos. `files` and `handoffFile` are relative to `projectRoot`.
- **Always resolve.** An unresolved change comes back on the next wait, and the
  agent will redo finished work.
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

### No MCP client?

**Copy** in the Changes tab puts the same brief on the clipboard; paste it into
any agent or chat. Every send is also saved as a markdown file under
`.local/designlayer/requests/` in the project.

**Send to agent** posts to `POST /__designlayer/agent`. The route writes that
file, queues the change for MCP, and answers `{ok, message, handoffPath,
changeId, outcome}`. `outcome` is `delivered` (an agent was waiting), `queued`
(the endpoint is up and nothing is waiting yet) or `undelivered` (nothing serves
the queue). A send that an agent's panel posted in the chat calls the route with
`via: "chat"`: the route writes the file, queues nothing, and answers
`outcome: "recorded"` with no `changeId`.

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
the layout instead of a transform, and a delete says to remove what the element
leaves unused. One line under the header tells the agent that none of the edits
is in the source yet. If an item went out in an earlier send, that line changes,
the item carries `**Sent before:**`, and the header adds `**Earlier changes:**`
with the earlier change ids.

```md
### 9. div #box
**Location:** #root > .page > #box
**React:** <App>
**Change:** Change the corner radius to 20px (was 12px)
**Instructions:**
- Set `border-radius: 20px` on this element. It is `12px` now.
- Tailwind: replace `rounded-xl` with `rounded-[20px]`.
- If the theme has a token with this value, use the token in place of the arbitrary value.
- Edit the JSX or template of <App> that renders this element.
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
| `resolve_change` | Marks it `applied` or `rejected` with a summary. |

Tell the agent to work the loop — wait, apply, resolve, wait again — and
pressing the button becomes the whole interaction.

`open_design_layer` and `get_selection` are not part of the loop. They belong
to [the editor beside the chat](#the-editor-beside-the-chat), and
`get_selection` works in every agent.

`resolve_change` is not bookkeeping. A change that stays pending is a change the
next `wait_for_change` hands back, and an agent that never resolves will re-apply
its own finished work until you stop it.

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
