# Using Dezzi

## Requirements

- Node >= 20.9
- A React app (Next.js, or Vite) or an Angular app, with a dev script (the start
  screen and `--dev` both run it for you; with neither, start the dev server
  yourself first). Which one it is is detected from the host's `package.json` —
  see [Angular hosts](angular.md).
- Or a folder of plain HTML pages, served by any static server you started
  yourself. It needs no `package.json`; see
  [Plain HTML pages](#plain-html-pages).
- App Router and Pages Router are both supported, and neither requires a
  `next.config` file. The overlay can inspect and edit any Next app. Every edit
  becomes a note; on a Tailwind host the brief also names the Tailwind class to
  write.
- A project under a folder macOS guards — Documents, Desktop, iCloud Drive — is
  supported. Such a folder can read perfectly and still refuse `stat`,
  `realpath`, `mkdir` and `write` to this process, which is enough to break a
  tool that assumes a readable path is a fully usable one. The config is read as
  source rather than imported, the working directory is taken from config rather
  than read back from the OS, and the containment guard and control defaults
  degrade instead of refusing.
- The package installs `react-rewrite-cli@0.1.1` exactly. The runtime patches
  that build's minified bundle at serve time with 23 exact-once splices; a
  different version will not patch, and the launcher tells you so instead.

## Install

The package is not on npm; run `npx dezzi` inside a git clone.

1. **Recommended (keeps your host app's `package.json` untouched):** Clone Dezzi
   outside your app, install its dependencies (its prepare script builds `dist/`),
   and launch it from inside the checkout:

   ```sh
   git clone https://github.com/phil8-li/dezzi.git
   cd dezzi && npm install
   npx dezzi
   ```

   On macOS, you can also install the Dock app from the same clone (`node desktop/mac/install.mjs`)
   without triggering macOS's unsigned-download prompt, or download
   [`Dezzi-for-Mac.dmg`](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.dmg)
   / [`Dezzi-for-Mac.zip`](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.zip)
   on [GitHub Releases](https://github.com/phil8-li/dezzi/releases). Note: the `v0.1.1` Mac
   download is not signed or notarized, needs Node.js 20.9+, and fetches Electron (~105 MB)
   during setup; macOS asks you to confirm it once, or you can run the installer with `bash`.

2. **Optional — add as a dev dependency (edits your host app's `package.json`):**
   If you want `dezzi` scripts inside a project you open every day, install the
   built checkout as a folder devDependency (run `npm install` in the Dezzi
   checkout first, because npm does not install dependencies for a folder
   dependency):

   ```sh
   cd your-app && npm i -D ../dezzi
   ```

   To hand off one immutable artifact instead, run `npm pack` in this package
   and install the resulting `.tgz` file.

   Optional scripts for a project that added the dev dependency:

   ```json
   {
     "scripts": {
       "design": "dezzi --dev --open 3000",
       "verify:dezzi": "dezzi --verify"
     }
   }
   ```

3. When developing the package itself, rebuild after a change under its `src/`:

   ```sh
   npm run build
   ```

   You will rarely have to. The launcher compares `dist/` against `src/` at
   startup and rebuilds a bundle that has fallen behind, saying so in a line you
   cannot miss — an editor that silently served last week's `src/` is the kind
   of thing that gets debugged for an hour. Installing a prebuilt `dist/` with
   no `esbuild` present is still supported: it starts, and serves what it has.

4. Ignore the state directory:

   ```
   .local/dezzi/
   ```

## Updating

Dezzi checks GitHub for new commits on `main` a few seconds after the
start screen opens, then every hour, and again when your Mac wakes from sleep
(with an automatic retry after two minutes if a background check fails).

- **In the Mac app:** Click the update icon or **Update available** pill in the
  title bar — or choose **Dezzi › Check for Updates…** from the menu bar — to
  open the **Auto-Update Inspector** right over your current tab. It shows your
  installed version and commit, when Dezzi last checked, the incoming commit list
  with a GitHub diff link, a **Check now** action, and one-click **Update and
  restart** with a live progress bar.
- **In the browser start screen:** Home shows **Update available** with what
  changed, a progress bar while updating, and **Update and restart**.

**Update and restart** downloads the update, rebuilds and verifies it safely,
restarts Dezzi, and reopens open editors on their remembered ports. After
restart, the Mac app confirms the landed commit with a toast (or alerts you with
**Try again** if the previous version came back). Notes are kept. Unsent edits
come back on reload only where the page still matches what they were made
against, so send them first.

From a terminal:

```sh
npx dezzi --check-update   # say whether main has new commits
npx dezzi --update         # update, then restart dezzi yourself
```

What gets updated depends on how Dezzi was installed:

| Install | Update |
| --- | --- |
| A git clone (the README, the landing page, `npm i -D ../dezzi`) | Fast-forwards `main`, then runs `npm ci` if the lockfile changed, else the build. A failed build puts the clone back on the commit it was on. |
| The Mac download (`Dezzi-for-Mac.dmg` / `Dezzi-for-Mac.zip`) | Downloads that commit's archive from GitHub, stages it beside the app, reuses `node_modules` via copy-on-write when `package-lock.json` is unchanged (or runs `npm ci`), builds and verifies it, then atomically swaps the folders. The running copy is untouched until the swap. |
| A packed `.tgz` | Not updated. Install the new version the way you installed this one. |

A clone with uncommitted changes, on another branch, or with commits that
`main` does not have is never touched: the inspector and start screen say why,
and you update it with git. Set `DEZZI_NO_UPDATE_CHECK=1` to turn the check off.

## Start

```sh
npx dezzi
```

With no arguments it opens a start screen in your browser and asks which app to
edit, which page of it to open, and where its source is.

- **Which app.** It scans the usual dev-server ports and lists what answered, by
  page title, so `Host App` is what you click rather than `127.0.0.1:3000`.
  Nothing running yet is fine — type the URL you want and it will start the app
  for you. A running app usually knows its own folder, so picking a row fills
  the folder in for you; a row that cannot work its folder out clears the field
  and says so, rather than leaving the previous row's folder standing.
- **Which page.** The URL is where you say it. Type `127.0.0.1:3000/pricing` and
  that is the page you land on, not the app's `/`.
- **Where its source is.** Type or paste the folder's full path. `~` works, and
  so does a folder dragged onto a terminal — the shell's escaping is undone for
  you — so Finder's Copy as Pathname, `pwd`, and the command line of the running
  dev server all produce something the field takes as-is. It reads that folder's
  `package.json` to confirm it is the right project and to find the dev script,
  and tells you what it is about to run before you commit to it.

Press the button and it does the rest: starts the dev server if it has to, waits
for the app to answer, mounts the editing proxy in front of it, and puts the tab
you are already in onto the editor. The page you land on is your app — the
editor is the chrome around it.

An app that is throwing still opens. A dev server answering 500 has plainly been
found, and a broken render is exactly when you want the overlay in front of it.

That is the whole flow, so nothing about your project has to change first. There
is no config file to write, no script to add, and no dependency to install into
the app you are editing.

### Recent and archived apps

The start screen remembers every app you have edited. Running apps (not already
open in tabs) appear first, followed by stopped recent apps in the same list.
Choose a stopped app and press **Start editing** — or open **More** (⋯) and
choose **Start server** — to start its dev server using its saved command,
detected dev script, or connected local AI harness. To rename or put an app
away, open **More** (⋯) for **Rename app**, **Archive branch**, or **Harness
commands…**. When a local AI harness is connected (or an archive command is
saved), **Archive branch** confirms before archiving the git branch and hiding
the app in Dezzi; when disconnected, it hides the app in Dezzi immediately with
**Undo** in the toast. When you open an archived app again (via the address
form, or a terminal start), it comes out of the archive by itself.

In the Mac app, the start-screen tab is labeled **New**. Right-click an app tab
for **Rename app…** or **Archive app** (Undo in the toast puts the tab back),
and the **New** tab's row menu offers **Rename app**, which updates the tab, the
editor's header and the brief at once.

### Plain HTML pages

A folder with an HTML page at its top level, and neither React nor Angular in a
`package.json`, opens as plain HTML. Start its static server yourself, such as
`python3 -m http.server` or `npx serve`, because there is no dev script to run.

- A server that serves the folder at `/` is listed with the other apps. One on
  a port the system picked (32768 and up) is not, because programs start such
  servers for their own use; paste its address instead.
- A server that answers `/` with something other than a page, or mounts
  folders under a prefix such as `/p/<folder>/`, cannot be listed from its
  port alone. Paste the page's address once. The start screen finds the folder
  by matching the page to the file on disk it came from, and lists the app
  from then on while its server runs.

The editor works as it does on any host. The Code tab shows HTML, and each note
names the `class` attribute. No component names are known, because no framework
renders the page.

### Appearance (accent color and cursor)

Dezzi's accent color and cursor style are settings in the **Appearance** footer
section of the **Actions** tab (collapsed by default). Expand **Appearance** and
pick a swatch in the **Accent color** row: Indigo (the default), Red, Orange,
Yellow, Green, Teal, Violet or Pink. The choice is kept on this machine, and
every editor, the start screen and the Mac app follow it at once: selection,
focus rings, the active tool, and the avatar.

The avatar is Dezzi's mascot, a small furry pointer with two eyes. While
**Avatar cursor** is on (the default), the toolbar's Inspect icon wears the
avatar, the pointer over your page is the avatar in Inspect mode, and it turns
into a speech bubble in Notes mode. Turn **Avatar cursor** off to use the
original standard cursor arrow in the toolbar and the browser's own cursors over
the page. The avatar also shows up where Dezzi works or waits for you, such as
the launch, the waiting screen and the hidden editor's button.

## Getting the editor out of the way

**⌘. — Ctrl+. on Windows and Linux**, the same key Figma uses, and the collapse
button in the toolbar does the same thing. The panels slide out to the edges
they are docked to, the bar drops through the bottom, and the app gets the full
window and its own clicks back — the same pass-through as interactive mode, with
nothing left on screen to argue with it. What stays is one round button in the
bottom-right corner; press it, or the shortcut again, and everything comes back.

The shortcut works from anywhere on the page, including while the editor is
hidden and the focus is somewhere in your app — it is the way back, so it cannot
depend on the editor having the keyboard. Typing a full stop into one of the
editor's own fields is left alone.

To use the app for a moment without hiding anything, hold **Space** in Inspect
or Notes mode. The app takes your clicks while the key is down, and letting go
puts you back in the mode you were in. In a text field, a menu, a token list or
the color popover, Space keeps its usual meaning.

Drag that button somewhere else if it is standing where you want to look. It
stays inside the window, it remembers where you left it, and the drag that ends
on it does not also count as a press.

## Which panels are open

The editor opens with the inspector alone, on the right. The left panel (the
app chooser, Layers and Design options) stays closed until you ask for it with
the toolbar's left-panel button or **⇧⌘\\**, so your app keeps the room. That
holds in a browser tab, in the Mac app and in a coding agent's panel. A page
load closes it again.

## In your coding agent's panel

In a coding agent that shows MCP apps, the editor opens in a panel beside the
chat: ask the agent to open Dezzi. **Send to agent** then posts your notes
and edits in that chat, and the agent can open a page or select an element in
the editor. See
[The editor beside the chat](agent-handoff.md#the-editor-beside-the-chat).

## Resizing the panels

Grab the inner edge of either panel and pull. There is no gutter and no grip to
find — the hairline between the chrome and your app *is* the handle, and it
lights up when the pointer is near enough to take it. Your app reflows while you
drag rather than when you let go, so the layout you widened the inspector to
look at is the layout you end up looking at.

| Gesture | Does |
| --- | --- |
| **Drag** the inner edge | Resize. The app follows live. |
| **Arrow keys** on a focused edge | 10px a press; 50px with Shift, or Page Up/Down |
| **Home / End** | Straight to the narrowest or widest the panel may be |
| **Double-click** the edge | Back to the width it started at |
| **Drag past half the minimum** | Closes the panel, same as its toolbar toggle |

Each panel keeps its own bounds: it will not go narrower than its contents can
use, and neither may take more than about a third of the window, so the canvas
stays the largest thing on screen. Shrink the window under two wide panels and
they give room back until the app has room to be looked at; grow it again and
they return to the widths you set. Those widths outlive the tab.

The resizing is [`motion-panels`](https://motion-panels.letstri.dev), wired
through its framework-agnostic core rather than its React adapter, because this
overlay is plain DOM. The library owns the drag, the bounds, the keyboard map
and the settle; the panels keep their own stylesheet, and nothing about how the
chrome looks at rest moved to make room for it.

## The canvas is your app's viewport

The panels do not cover your app — they take room from it. So do the rulers,
from the top and the left, while they show. The strip between
them is inset as padding on `<html>`, so an app laid out in percentages reflows
into it on its own, and two more things are made to agree with it:

- **Viewport units.** `100vw` and `100vh` mean the window, and the window does
  not change when a panel opens, so an app sized that way used to stay full
  width and run on underneath the inspector. Those declarations are re-pointed at the canvas
  while the editor is up, in the live CSSOM — no file is touched, and hiding the
  editor with <kbd>⌘.</kbd> puts every one of them back.
- **Breakpoints.** A `@media (max-width: 1024px)` is asked about the canvas
  rather than the window, so a 940px canvas inside a 1440px window wears the
  layout it would wear in a 940px window — measured on a real prototype, down to
  the pixel. Height queries do the same while the rulers take 20px from the
  top. Close the inspector and the app crosses its own breakpoints as it
  widens.
- **Fixed layers.** A drawer, a toast or a floating panel placed with
  `position: fixed` is laid out against the window, so a drawer at `right: 0`
  used to open underneath the inspector. Its offsets and percentage widths are
  measured from the canvas edges instead, and a modal `<dialog>` centres between
  the panels. A menu or hover card your JavaScript placed under its button was
  placed from measured positions, so it is already right and is left alone.

Three things stay on the window, because nothing here can honestly move them:
stylesheets served from another origin, anything written into an inline `style`
attribute (a `vw`, a fixed element's offsets), and `matchMedia` in your app's
own JavaScript. One thing moves too far: a fixed element inside a transformed
or filtered ancestor is laid out against that ancestor, which is already in the
canvas. If one part of a layout ignores the panels, it is almost always one of
these.

Two limits come with the rulers. First, a sticky header moves down 20px only
when it sticks to the page: inside a container that scrolls, it sticks at that
container's top, as you wrote it. It still sits 20px lower inside a scrolling
container Dezzi does not see: one made scrollable by an inline `style`, a
`<dialog>` that the browser scrolls, or a `<body>` that scrolls instead of the
page. So does a sticky sidebar that scrolls its own list inside another
scrolling container. Second, in an app that scrolls an inner container instead
of the page, the rulers' ticks do not move with it.

## Rulers and guides

Press the ruler button, third in the toolbar, or **⇧R**. A ruler appears
along the top and the left of the page, outside it: the page moves in by 20px,
so nothing is covered. The numbers are the page's own coordinates (0 is the
page's top-left), and the selected element's extent is marked on both rulers.
They replace the X and Y the Design tab used to show, which counted from the
window, not the page.

In Inspect, drag out of the top ruler for a horizontal guide or the left ruler
for a vertical one. A guide snaps to the selection's top, middle and bottom (or
left, centre and right), and a badge shows where it is. Drag it back onto its
ruler to remove it, or press Escape to put it back. Elements you move or resize
snap to guides. A guide passes under the selected element's handles, so you can
still resize from an edge a guide sits on. Double-click the square where the
rulers meet to clear the page's guides. Each page keeps its guides, and each
app remembers whether the rulers are on, in this browser.

## The Design tab

The Design tab keeps Figma's sections and names, and each control writes the
CSS a web developer would write for the element.

- **Spacing.** Margin and padding are one box, drawn the way a browser's
  inspector draws it: margin outside, padding inside, four sides each, and the
  content size in the middle. Type a number in a side, press ↑ or ↓, or drag
  across it. Hold **⌥** to set the opposite side too, or **⌥⇧** for all four.
  When your project has spacing tokens, a click on a side lists them under it.
  A margin can be `auto` or negative. Point at a side and the page shows its
  band; on the canvas you can drag a margin band as you drag a padding band.
- **Color.** Press any color well, or a color's name, to open the color
  popover: drag in the square and along the hue bar, type a value, or pick a
  color token from a list or a grid. A drag is one change and one note. An
  `oklch()` or Display P3 color stays in its own space. A raw color reads the
  same everywhere in the tab: `2F56C4`.
- **Position** shows only what CSS has for the element: Alignment inside a flex
  or grid parent (it moves that one child, with `align-self`), the offsets of an
  absolutely placed element (R and T for a badge pinned to a corner), and
  Rotation on an element that is already turned, an image or an icon. A
  paragraph in normal flow has no Position section. Dragging or nudging an
  absolutely placed element on the canvas changes those same offsets, so the
  row reads the new numbers. For an absolutely placed element with no
  positioned parent and no offset of its own, the row shows its left and top as
  your page has them, the same with the rulers on or off.

What left the tab, and where it is now:

- The Arrange buttons: **⌥⌘]**, **⌘]**, **⌘[** and **⌥⌘[**, the canvas menu,
  or a drag in the Layers panel.
- X and Y: the rulers.
- The Padding row and the margin and padding token rows: the Spacing box.
- The vertical text alignment rail: in auto layout, the alignment pad sets the
  same thing; outside it, CSS has no such property. Justify is now the fourth
  option of the text alignment rail.
- **Make parent auto layout**: select the parent (**⇧Enter**), then press **⇧A**.
- The text color's eye, which wrote `color: transparent`: hide an element with
  Appearance's eye or **⇧⌘H**.

## Every page at once: canvas view

Press the grid button, fourth in the toolbar, or **⇧1**. The page you are on
shrinks into a frame on a board, and every other page of the app appears beside
it, each laid out at the width you were editing at. Each frame is your real page
running in an iframe, so fixed headers, breakpoints and data all look the way
they do live.

| Gesture | Does |
| --- | --- |
| **⌘/Ctrl + scroll**, or pinch | Zoom around the pointer |
| **Scroll**, **Space + drag**, middle-drag, arrows | Pan |
| **+** / **−**, **⇧0**, **⇧1** | Zoom in or out, 100%, fit everything |
| **Live** (top-right of a frame, on hover) or double-click | Back to the live page, on that page |
| **Esc**, or the grid button again | Back to the live page you came from |

Going live on the page you came from is instant: that page never went away, it
was behind the board. Going live on another page flies into its frame and then
moves the live page there: client-side when the app's router answers (Next's
Pages Router, or any router that listens for `popstate`), and with an ordinary
page load when it doesn't.

Collapsing the editor with **⌘.** keeps you on the board. The board takes the
room the panels gave up, and the frames are laid out again at the new width.

Which pages appear: the routes read from the project (Next `app/` and `pages/`,
React Router and Angular route files, from `GET /__dezzi/pages`) plus the
links on the page you are on. A dynamic route such as `/blog/[slug]` appears when
the page links to a concrete one. The board shows up to 16 pages, and keeps up to
8 of them loaded at once, loading the rest as you pan toward them.

Frames never contain the editor. The launcher keeps the editor bundle out of
every frame, and each frame also hides the editor's chrome, the vendor overlay,
companions and your configured dev chrome. An editor started before canvas view
was added can't guarantee that, so there the toggle says to restart the editor
instead of opening. A page the host would refuse to show in an iframe
(`X-Frame-Options`, CSP `frame-ancestors`) is let through for same-origin iframe
requests only; every other response keeps those headers.

## Switching apps

The chooser lasts as long as the session, not as long as the first app you pick.
The command you ran stays a supervisor on 3455 and never becomes an editor
itself; each app you choose is a child process it starts and watches. So
designing a second app is not a quit and a restart.

Several apps can be open at once, one editor each. Starting an app never stops
another app's editor: the first app's editor keeps running, on its own proxy
port. Choosing an app that already has an editor goes to that editor instead of
starting a second one. An editor stops only when you press **Stop** for it on
the start screen, when it crashes, when you choose a different project folder
for the same app port (that one editor is replaced), or when the supervisor
exits.

Each app keeps its proxy port across restarts, because some editor settings are
still stored per browser origin: the first app gets 3456 (socket 3457), the next
3458/3459, and so on, skipping ports already in use. The pairs are remembered in
`~/.local/state/dezzi/ports.json`. Passing `--proxy-port`/`--ws-port` to
the supervisor moves the first pair; the rest follow from there. When those ports
are free, the first editor takes them even if its app remembers another pair.
A pair still held by a running editor of the same app stays that app's; the run
borrows another.

Notes and their settings are kept on this machine, in
`~/.local/state/dezzi/storage/`, as well as in the browser. They follow an
app across ports, host names and the Mac app. Notes saved before this version
live only in the browser at the address they were made on; open that address
(for example http://127.0.0.1:3456) once and they are brought over.

From inside the editor, the **Choose app** pill in the toolbar is the way back.
Edits you have not sent live only in that tab, so the first click
arms the control rather than leaving — it asks, and reverts on its own if you
walk away. An editor started any other way has no such pill, because there is no
chooser behind it to return to.

## From the command line instead

If you already know the port, name it and the start screen is skipped:

```sh
npm run design            # dezzi --dev --open 3000
```

If a dev server is already up on the port, it attaches to that one instead and
leaves it alone, including on the way out: `Ctrl+C` only stops a server this
command started.

Without `--dev` the app has to be running already, and the launcher says so
rather than failing inside the vendor's health check. Without `--open`, open the
**proxy** URL it prints — not your dev server. The line to trust is the one
prefixed `[dezzi]`; the vendored CLI prints a banner just above it that
reports the ports it asked for rather than the ones it bound.

```
Usage: dezzi [appPort] [options]

  (no arguments)          Open the start screen: pick a running app and its folder
  appPort                 Dev server port (default: config app.port, else framework detection)
  --start / --no-start    Force or skip the start screen (default: when no port is known)
  --dev                   Start the app's dev server too, and attach when it is up
  --dev-script <name>     npm script --dev runs (default: config app.devScript, "dev")
  --config <path>         Config file (default: nearest dezzi.config.mjs above cwd)
  --project-root <path>   Project the config loads against (default: the current folder)
  --start-screen-port <n> Port for the start screen (default: 3455, else any free port)
  --proxy-port <n>        Port for the editing proxy the browser loads
  --ws-port <n>           Port for the source-edit WebSocket
  --host <host>           Dev server host (default: 127.0.0.1)
  --open / --no-open      Open the editing URL on start (default: no; the start screen opens)
  --verbose               Pass the vendored CLI's verbose logging through
  --verify                Check the vendor patch still applies, then exit
  --check-update          Say whether a newer Dezzi is on GitHub, then exit
  --update                Update this copy of Dezzi to the latest, then exit
  --print-config          Print the resolved config as JSON, then exit
  --help
```

`--dev` runs your own npm script with `PORT` set, plus `--port`/`--host`
(`--hostname` on Next) where the framework ignores `PORT` or binds IPv6 by
default, so whatever that script already does — env files, wrappers, extra flags — keeps happening. The start
screen takes the same path: the script it names in the hint is the one it runs.

Because the folder you choose is the project root, the config file is discovered
from there rather than from wherever you happened to be standing when you typed
the command.

`--verify` is worth running in CI. It is the check that fails loudly when a
dependency bump moves the vendored bundle out from under the patch.

Every edit is undoable with the platform's own pair — `⌘Z` and `⇧⌘Z` on macOS,
`Ctrl+Z` and `Shift+Ctrl+Z` elsewhere — and with the two toolbar buttons, which
run the same call. The timeline lives on the writer rather than on the panels,
so a section added later is undoable without being wired up for it, and it
covers the preview and its note together: undoing a change also takes its
note out of the Changes tab.

Dragging and resizing on the canvas go through that same writer, so a gesture is
one undo step and one note in the Changes tab, such as "Change the width to
200px (was 120px)". A gesture that moved and resized at once is a single step,
not three.

## As a Dock app on a Mac

`desktop/mac` installs Dezzi as a Mac app, which is a nicer front door
than a terminal for the way this is actually used: opened in the morning, left
running, switched between apps all day, and updated in one click from its title
bar.

Download [`Dezzi-for-Mac.dmg`](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.dmg)
(or [`Dezzi-for-Mac.zip`](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.zip))
from [GitHub Releases](https://github.com/phil8-li/dezzi/releases) and run
`Install Dezzi.command` (installs the Electron Mac app in `/Applications/Dezzi.app`).

Or install directly from a git checkout (no macOS quarantine flag, no security
prompt). The app runs from the checkout, so keep it where it is:

```sh
git clone https://github.com/phil8-li/dezzi.git
cd dezzi && npm install
node desktop/mac/install.mjs              # install and open Dezzi.app
node desktop/mac/install.mjs --status     # LaunchAgent, health, start screen, app
node desktop/mac/install.mjs --uninstall --yes
```

Nothing is compiled and no Mach-O binary is re-signed: the installer downloads
stock Electron at a pinned version, verifies its SHA-256, and rebrands its
Info.plist and icon to Dezzi. A user LaunchAgent starts a loopback-only desk
server at login, which keeps the start screen up and restarts it if it dies;
the Electron window frames the desk page with a native title-bar tab strip and
Auto-Update Inspector. An existing start screen is adopted rather than killed,
and `--uninstall` stops only Dezzi's own Electron binary.

Once it is installed, an editor opened in a browser tab shows **Open in Mac
app** at the foot of its left panel. The editor opens with that panel closed,
so show it first (the toolbar's left-panel button, or **⇧⌘\\**). Clicking the
banner hands the page to the app: the
app comes forward (or starts), opens the page in that editor's tab, and the
browser tab disconnects from the editor. The banner is left out inside the app,
and on any machine without it.

[desktop/mac/README.md](../desktop/mac/README.md) has the whole thing, including the policy table it was
designed against. The suite is `desktop/mac/test/desk-cases.mjs`; it is in
`npm test` and skips loudly off macOS.

## Deleting a layer

Select an element and press **Delete** or **Backspace** — the same pair Figma
takes, from the canvas or from a row in the Layers panel. Each row also carries
a trash button beside its lock and eye, for when the keyboard is not where your
hand is. A multi-select deletes as one step, and selecting a parent along with
one of its own children deletes the parent once rather than cutting two
overlapping holes in one file.

**Cmd+Z puts it back**, between the same two siblings it came from, and takes
its "Delete this element" note out of the Changes tab.

Locked layers are not deleted. The tree can still select one — that is the only
way back out of the lock — so the refusal lives with the delete itself rather
than with the canvas.

## Where a change ends up

Every direct edit becomes a note in the Changes tab, written by the editor in
plain words: "Change the text to “Save changes” (was “Save”)", "Change the width
to 200px (was 120px)", "Bring it to the front of its siblings", "Delete this
element". That covers text you retype on the page by double-clicking it, and
layer order changed from the Layers panel, the canvas menu, or ⌘] and ⌘[. Dezzi
previews the edit on the page and writes nothing to your source files.

Drag an element on the canvas, or nudge it with the arrow keys (Shift for
10px), to move it. An absolutely positioned element moves by its own offsets,
the ones its Position row shows ("Change the left offset to 64px (was 40px)"),
and keeps its transform. Any other element moves by `translate` ("Move it 24px
right"), and the brief asks your agent to get it there through the layout. So
does an absolutely positioned element with no positioned parent that sets no
left or right (or no top or bottom): it sits against the browser window, and
the editor around your page would put its own width into that number.

Drag a padding, a margin or a gap on the canvas, and a drag that comes near one of your
spacing tokens snaps to it and names the token; hold **⌘** (Ctrl on Windows and
Linux) for any pixel. In Notes mode a click pins a note, and a drag draws on
the page: circle, underline or point at what you mean, then write the note.
The brief tells your agent what each stroke marks.

**Copy** and **Send to agent** hand the notes over as a brief with detailed
instructions for each edit: the exact CSS, the Tailwind class to write, and
where to make the change. Your coding agent makes each change in code, the way
it would for a note you typed. See
[Handing changes to your coding agent](agent-handoff.md#the-changes-tab).

Press **⌘↵** (Ctrl+Enter on Windows and Linux) anywhere in the editor to do
what **Send to agent** does. In the note box, **⌘↵** saves the note, then
sends; the box says "⌘↵ to send now" when there is an agent to send to. With
no agent, **⌘↵** only saves the note, and a toast says how to copy the notes
instead. In any other text field, yours or the editor's, the keys stay the
field's.

Turn on **Send all when a note is saved** in the Changes tab's
settings, and saving a note sends every open note and edit, as **Send to
agent** does. It is off by default, and it shows only while **Send to agent**
is offered.

### Ask agent: a request in one click

Right-click a layer, or press the speech-bubble button in the Design tab's
header, and pick a request: **Polish**, **Tidy spacing**, **Use design tokens**,
**Check accessibility** or **Improve copy**. Dezzi adds a note with a
written-out request to every selected layer, in the Changes tab, like a note
you typed. Press **Send** in the toast to send it now, or keep collecting notes
and send them together. **Add a note…** at the bottom of the list opens the
note composer on the layer. Your team can add its own requests with `passes`
in `dezzi.config.mjs` (see [Configuration](configuration.md#passes)).

### When your agent asks you to choose

An agent that works a change can show you two or three style options on the
element itself before it writes code. A one-line bar appears beside the
element: point at an option to see it on the page, click it to keep it (it
becomes an ordinary edit in the Changes tab, with undo), or pick **None**.
Arrow keys move between options, Enter keeps one, Escape dismisses. The row
reads "Working: 3 options to pick" while the bar is up. The agent can also say
what it is doing (the row's tooltip quotes it), read the notes you have not
sent yet, and select an element for you on any page.

### After you send

Each row says what became of it, in one word after its number:

| Word | Meaning |
| --- | --- |
| **Sent** | The send left the editor. No agent has taken it yet. |
| **Working** | An agent has it. |
| **Asking** | The agent Dezzi started waits on you: it asks before a step, or asks you one question before it goes on. Answer it on the run card. |
| **Done** | The agent made it. For an edit, the page now gives what you set. The row adds what the agent said it did for that item. |
| **Adapted** | The agent made the edit with another value. The row says what the page gives now. |
| **Not applied** | The agent said done, but the page still gives the old value. |
| **Rejected** | The agent did not make it. The row gives its reason. |
| **Stopped** | The agent Dezzi started stopped before it finished: it failed, it needs you to sign in, or you pressed **Stop**. The row gives the reason, except after your own Stop. |
| **Undone** | You pressed **Undo** on the run card. The files that run changed are back as they were. |

Hover a row to read the state as a sentence, with the agent's summary. When a
send is done or rejected, one toast says so, wherever you are in the editor.

The pin on the page shows the same state, so you can follow the work without
the panel:

| Pin | When |
| --- | --- |
| The indigo disc with its number | Not sent yet, **Sent**, **Asking**, **Not applied**, **Rejected**, **Stopped** or **Undone**: it still needs you or an agent. |
| The same disc with a turning arc around it | **Working**. With reduced motion turned on, the arc stays and does not turn. |
| A grey disc with a check | **Done** or **Adapted**. |

Hover a pin to read its note and the state sentence. Pointing at a pin still
lights its row, and a click on a note's pin still opens the note.

For an edit, Dezzi checks the page itself. It takes the preview off for
a moment and reads what your code gives. When the code gives the value you
set, the preview goes and the row says **Done** at once. When the agent says
it is done, the preview goes in every case, so the page shows what your code
gives. A rejected edit keeps its preview.

A **Done** row leaves the list with its ✕, with the clear button, or on your
next send. A **Rejected** or **Not applied** row stays until you change it.
After a send, an edit's ✕ only takes the row off the list. It never writes
the old value back over code that changed. The next brief leaves out the
items the agent already answered. When you bind a design token to a value,
the brief names the token and tells the agent to use it. A value you typed
that equals one token reads in amber with a dotted underline in the Design
tab, in every field and Spacing box side; press the field or the token's
hexagon beside it, then Enter, to bind it. A token named by a number, such as
`--space-6`, is called `space-6`, so it never reads as a number of pixels.

With a Dezzi server that is older than the page, rows say **Sent** and
nothing more.

When a change makes the dev server reload the whole page, the edits come
back. Sent edits come back as sent rows, and the rows and the run card go on
saying what the agent does. An edit you had not sent comes back with its
preview when the page still gives the value you changed it from, and **⌘Z**
takes it back. An edit Dezzi cannot put back safely is dropped, and one
toast says how many: the element is gone, the page gives another value now,
or the edit was an icon swap. Going to another page, or opening this page
again from a link, is not a reload: unsent edits stay behind, as before.

### When Dezzi starts the agent

You do not need an agent that is already running. When CloudCode or JetSki is
installed on this computer, its name is in the **Send to** menu in the Changes
tab's settings, above **Current chat** and **New chat**. In a browser tab or
the Mac app with no agent attached, the first installed agent is the target
until you pick another.

1. Pick the agent under **Send to**.
2. Under **Agent may**, keep **Edit files**, or pick **Ask each time** or
   **Do anything**. With **Edit files**, the agent reads and edits source files in
   this project without asking. It asks before it runs a command or edits a
   config, package or dot file.
3. Press **Send to agent**.

Dezzi starts that agent's own program in your project folder. The agent
uses its own sign-in. Dezzi puts nothing on the clipboard for this send.

Each send starts a new session of the agent, so the agent begins every task
with a clean context: nothing from an earlier send carries over. The agent's
program stays open between sends, so the next one starts fast. When you answer
the agent's question (below), the answer goes on in the session that asked.

A card under the list shows the run: the agent's name, a word for its state
(**Queued**, **Starting**, **Working**, **Asking**, **Done**, **Stopped** or
**Undone**), the time while it works, and what it does now. Press the card's
first line to read the log: where the agent works (the repository folder,
the branch, and after the run the lines added and removed, such as
"app · main · +12 −3"), then for a done run up to five changed lines that
Dezzi read from the files itself (`src/App.jsx:14  p-4 → p-6`, then
"and 7 more lines"), then each step, and what the agent said. In a narrow
panel the values move under the file name, and both stay whole; only a value
longer than a whole line is cut, in its middle. Press Tab to the changed
lines, or click them, to read every line whole.

- **Stop** ends the run. Press it once. Files it already changed stay
  changed; **Undo** can put them back, except in a folder that is not a git
  repository, where no run can be undone. The card then says how many files it
  changed, or "Changed no files before it stopped." The rows say **Stopped**,
  and the next send carries them again.
- Dezzi stops a run by itself, and the card says why, when the agent
  says nothing for 5 minutes while no step is running ("CloudCode said nothing
  for 5 minutes. Changed 2 files."), when it switches itself to a mode that makes
  changes without asking under **Ask each time** or **Edit files**, or after
  15 minutes.
- When the agent asks before a step, the card shows its question with **Allow**
  and **Deny**. If you are on another tab, a toast tells you, and **Show** opens
  the Changes tab.
- When the agent cannot finish without you, it ends its turn on one question.
  The card and the rows say **Asking**, and the card shows the question with
  one answer field. Type the answer and press Enter or **Send**: the agent goes
  on with the same notes, and the rows say **Working** again. If the result is
  already right, answer “go on”. Nothing else sends those notes meanwhile.
  **Undo** puts back every run of those notes and drops the question.
- **Undo** puts back every file changed during the run, your own saves
  meanwhile included, and deletes files created during it. Files `.gitignore`
  lists stay as they are. Press it once,
  read what it will do, and press it again. If you changed some of those files after the
  run, the card says how many, and **Undo the rest** puts back only the others.
  Your notes stay on the list, and the next send carries them as new work.

The tab repaints as edits land, so an edit made while it is open appears in it.
Only while it is the tab being looked at — a hidden pane is read when you
switch to it, which keeps it off the hot path of a drag.

### Agents on the start screen

The **Agents** section of the start screen (**Home** in the Mac app) lists the
coding agents on this Mac that Dezzi can start. In a browser tab that
opens on **Continue editing?**, press **Open another app** to see it. Each
agent has a row with one word:

- **Connected**: the agent is in the **Send to** menu. An installed agent is
  connected until you disconnect it, so a send needs no setup.
- **Not connected**: you disconnected it. Press **Connect** to put it back.

**Connect** checks the agent first: Dezzi starts its program, waits up
to 15 seconds for it to answer, and stops it. The check opens no chat and
sends nothing to a model. If the agent does not answer, a line under the list
says why, and the agent stays as it was. To check a connected agent, press
**Disconnect**, then **Connect**.

**Disconnect** only takes the agent out of the **Send to** menu. It does not
uninstall the agent, sign you out of it, or stop a run that is already going.
Dezzi keeps your choice in `~/.local/state/dezzi/agents.json`.

Under the rows, one line names the agents Dezzi can start that are not
installed: CloudCode, JetSki, Antigravity, Gemini CLI, Cursor, Claude Code and
Codex are the whole list. Claude Code and Codex connect through an adapter
program. When your Mac has the `claude` or `codex` CLI and not its adapter, the
section says so and gives the command:

```sh
npm install -g @agentclientprotocol/claude-agent-acp   # Claude Code
npm install -g @agentclientprotocol/codex-acp          # Codex
```

After you install an agent or an adapter, it shows as a **Connected** row the
next time the start screen comes to the front.
