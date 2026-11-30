# Chores that edit code

For a coding agent asked to do a chore on a prototype that DesignLayer runs:
move its dev server to another port, give it a name, or copy it. The MCP tools
are in [agent-handoff.md](agent-handoff.md); this page says which part of a
chore is a code edit and which part is DesignLayer's.

DesignLayer knows an app by two things: its project folder and its app port.
The start screen's lists, the name the Mac app shows, the page it was last on
and the editor's port pair are all kept under that pair, outside the project.

## Move the dev server to another port

1. Call `apps` with `action: "list"` and find the app's `key` (folder and
   port).
2. Edit the port where the project sets it: the `dev` script in
   `package.json` (`--port 5174`), `vite.config.*` (`server.port`),
   `angular.json` (`serve.options.port`), or `app.port` / `app.devPort` in
   `designlayer.config.mjs` when the project has one.
3. Tell the designer to stop the app on the start screen and start it again
   on the new port.

On the start screen, the app on the new port is a new row: folder and port
make the key. Its old row goes to Recent, and a name given to the old row
stays with the old row. Call `apps` with `action: "rename"` on the new key
to carry the name over. In the Mac app, a stopped tab follows its app to the
new port when exactly one running app has the same folder; with none or
several, the tab stays on the old port. Do not move a port while the designer
has unsent edits on the Changes tab.

## Names live in DesignLayer, not in the project

A display name ("Pricing · dark") is DesignLayer's: call `apps` with
`action: "rename"` and the app's `key`. The Mac app keeps the name, so the
call needs the Mac app. Never write a display name into the project to rename
an app: not `package.json`'s `name`, not the folder, not a config file. An
empty name goes back to the folder name.

## Rename or duplicate: not supported in this build

A real rename (move the folder) or a duplicate (copy the folder to a second
prototype) is not supported. DesignLayer does not follow a moved folder, and
a copy starts with no notes, no name and no history. If the designer asks for
one, say that it is not supported yet, and offer `apps` with
`action: "rename"` for the name.

## Put an app away

`apps` with `action: "archive"` or `"restore"` is the start screen's own
Archive and Restore. An archive stops the editor the start screen runs for
the app. An editor started in a terminal runs on; the archived row says
"Still running in a terminal". These actions answer only when the start
screen serves the MCP endpoint.
