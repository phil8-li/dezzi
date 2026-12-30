# Dezzi for Mac

An Electron Dock app for Dezzi on macOS (requires Node.js 20.9+; runs `npm ci` and downloads stock Electron ~105 MB during setup). The shipped `v0.1.1` download is not signed or notarized; see [Download package](#download-package).

- **Desk server** (`desk-server.mjs`): listens on `127.0.0.1:3454`, loopback only, and the window loads it as `http://localhost:3454`. A user LaunchAgent (`dev.dezzi.desk`) starts it at login. It keeps the start screen (`cli.mjs --start --no-open`, port 3455) running and restarts it with backoff if it dies. If a start screen is already running on 3455, the desk uses that one and never kills it.
- **Window**: an Electron app (`/Applications/Dezzi.app`, or `~/Applications/Dezzi.app` when `/Applications` is not writable) built from stock Electron 35.7.5 (see [Electron app from source](#electron-app-from-source)). It shows a tab strip in the title bar: New (the start screen), your open editors, `+`, and the Auto-Update Inspector. Drag a tab out of the strip to give it a window of its own, and onto another window's strip to put it back (see [Windows and tabs](#windows-and-tabs)).

## Install, status, uninstall

```sh
node desktop/mac/install.mjs                   # install and open Dezzi.app
node desktop/mac/install.mjs --dry-run         # print the plan, change nothing
node desktop/mac/install.mjs --status          # LaunchAgent, health, start screen, app
node desktop/mac/install.mjs --start | --stop  # restart / stop the desk server, keeping its editors
node desktop/mac/install.mjs --verify-window   # relaunch the app over CDP and check what it loads (an open window is reopened after)
node desktop/mac/install.mjs --uninstall --yes # remove the LaunchAgent, the app and its profile
```

Running the installer again is safe. It rewrites the plist, restarts the desk, and keeps the installed Electron bundle when the pinned version matches. The start screen the desk started, and every editor it started, stop with the desk, so before the installer restarts it, it saves those editors to `~/.local/state/dezzi/resume.json`, the file an update writes (see [Updates](#updates)): the new start screen reopens them on their ports. `--start` and `--stop` save them the same way; after `--stop` they come back if the desk starts again within five minutes. A start screen the desk did not start keeps running, and so do its editors. If the app is open, the installer and `--uninstall` quit it first (stopping only Dezzi's own Electron binary), and clean up any leftover files from the retired Chrome PWA version.

Tests: `node desktop/mac/test/desk-cases.mjs` and `node desktop/mac/test/electron-cases.mjs`. Icons: `icons/app-icon.svg` is the Dock icon and `runtime/favicon.svg` the tab icon, both the avatar, written by `node tools/build-avatar.mjs` from `src/core/avatar.ts` (`npm run verify` fails when they are stale). `node desktop/mac/make-icons.mjs` renders `icon-192.png` and `icon-512.png` in a headless Playwright Chromium and copies `runtime/favicon.svg` to `icons/mark.svg`. Re-running `install.mjs` updates the installed app's `.icns` and Dock icon automatically.

## Updates

The start screen the desk runs checks GitHub for new commits on `main` (`runtime/updater.mjs`, see [Updating](../../docs/using.md#updating)) on launch, every hour, and when the Mac wakes from sleep. The desk relays status in `/api/health` (`startScreen.update`) and proxies `POST /api/update/check` and `POST /api/update/apply`. The title bar carries the Auto-Update Inspector trigger (and **Dezzi › Check for Updates…** in the menu bar): click it to inspect version, incoming commits, and run **Update and restart** in one click.

- **Restart.** Once the files are new, the start screen saves its open editors to `~/.local/state/dezzi/resume.json`, writes a post-restart verification marker (`~/.local/state/dezzi/last-update.json`), and runs `launchctl kickstart -k` on this LaunchAgent in a process group of its own. launchd stops the desk and start screen and starts the desk again from the updated folder. The new start screen reopens the saved editors on their remembered ports.
- **Window.** The desk page carries the commit it was served from. When `/api/health` reports another commit, the window reloads and keeps its tabs, and shows a one-shot confirmation toast once the new commit lands. A background tab whose editor restarted loads it again when you select it.
- **Download installs** (no `.git`) carry `.dezzi-source.json`, the commit `package.mjs` built them from. The update downloads the new commit's archive, stages it beside `app`, reuses `node_modules` via APFS copy-on-write when `package-lock.json` is unchanged (or runs `npm ci --omit=dev`), builds and verifies it, then atomically swaps the folders.
- **Testing it.** `DEZZI_DESK_LABEL` runs a second desk under its own LaunchAgent label, so a test can update and restart it without touching the installed app. Give that agent its own `HOME` too: the desk keeps its tab copy and the editor registry under `HOME`, and a second desk that shares them frames the installed app's editors and takes their sockets.

## Download package

`desktop/mac/package.mjs` builds downloadable Mac release packages:

- `Dezzi-for-Mac.zip` — built by `node desktop/mac/package.mjs --out <dir>` on both macOS and Linux.
- `Dezzi-for-Mac.dmg` — compressed UDZO disk image built on macOS via `/usr/bin/hdiutil` when `--dmg` (or `--all`) is passed.
- `latest-mac.json` — release manifest containing `product`, `version`, `commit`, `shortCommit`, `date`, `builtAt`, `repository`, and each built asset's `name`, `size`, and `sha256` (written with `--manifest`, `--dmg`, or `--all`).

Build all three locally into `dist/release/`:

```sh
npm run package:mac
# equivalent to:
node desktop/mac/package.mjs --out dist/release --dmg --manifest
```

### Developer ID signing

For a signed build on macOS, select a Developer ID Application identity from
`security find-identity -v -p codesigning`. Set `DEZZI_SIGN_IDENTITY` to its
SHA-1 fingerprint and `DEZZI_SIGN_TEAM` to its ten-character Apple team ID.
Run `npm run package:mac -- --sign`. Keep the private key in Keychain.

For cloud-managed Developer ID, sign in to Xcode with an account that has
cloud signing access and an Apple Development certificate in Keychain.
Use that certificate’s full name for the intermediate archive. For example:

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export DEZZI_SIGN_TEAM="YOURTEAMID"
export DEZZI_SIGN_IDENTITY="Apple Development: Your Name (YOURKEYID1)"
npm run package:mac -- --cloud-sign
```

Xcode exports the archive using Apple’s managed distribution key. The same
Developer ID checks apply to both signing methods.

For a notarized release, set the signing variables above and store credentials
once with `xcrun notarytool store-credentials dezzi-notary --apple-id "$APPLE_ID" --team-id "$DEZZI_SIGN_TEAM"`.
Enter the app-specific password only at the local prompt. Xcode exports apps
with its cloud key. Signing a disk image with codesign also requires a local
Developer ID Application identity and private key for the same team.

```sh
export DEZZI_NOTARY_PROFILE=dezzi-notary
export DEZZI_DMG_IDENTITY="<local Developer ID Application SHA-1>"
npm run package:mac -- --cloud-sign --notarize
```

For local signing use that SHA-1 as `DEZZI_SIGN_IDENTITY` and run
`npm run package:mac -- --sign --notarize`. Optionally set
`DEZZI_ELECTRON_ZIP_DIR` to a directory containing arm64.zip and x64.zip.
Both must match the pinned Electron hashes. The packager submits each app
as a ZIP, staples and checks the app, then repacks it. It signs, notarizes
and checks the DMG before writing the manifest. Discard outputs on any error.
The installer script still requires the workaround below.

Release builds sign both architectures with hardened runtime and secure
timestamps. The installer verifies the matching app against the team ID,
Developer ID Application certificate and bundle ID before running it.
The signed shell uses port 3454. The server updates from main independently.
Reinstall a signed download to update the shell. The .command script is
separate from the signature. Signing alone does not notarize the app.

GitHub Actions requires the repository variable `MAC_TEAM_ID` and secrets
`MAC_CERTIFICATE_P12_BASE64` (base64 of a password-protected Developer ID
Application .p12 with private key) and `MAC_CERTIFICATE_PASSWORD`. The release
job uses an ephemeral keychain and fails before publication if signing fails.
Source installs and local packages built without `--sign` retain stock Electron.

Tagging a release (`v*`) runs `.github/workflows/release-mac.yml` on `macos-latest`, checks `npm run verify`, builds `Dezzi-for-Mac.dmg`, `Dezzi-for-Mac.zip`, and `latest-mac.json`, and publishes them to the GitHub Release.

Inside the download, `Install Dezzi.command` installs the Electron Mac app (`/Applications/Dezzi.app`) and its LaunchAgent. Double-clicking `Install Dezzi.command` from a browser download makes macOS 15+ show "Apple could not verify … is free of malware": the file is quarantined and unsigned, and right-click › Open no longer bypasses that. The user clicks Open Anyway in System Settings › Privacy & Security once, or runs it with `bash`; the package's `README.txt` says both. The uninstaller is written with `cat` (a new file has no quarantine flag) to `~/Library/Application Support/Dezzi/Uninstall Dezzi.command`, which opens on a double-click or with `bash`.

## Electron app from source

`node desktop/mac/install.mjs` installs the Electron app bundle and LaunchAgent desk:

- **Download**: stock Electron 35.7.5 from its GitHub release (about 105 MB), checked against the release's SHA-256 (pinned in `electron-app.mjs`) before it is unzipped. `DEZZI_ELECTRON_ZIP=<zip>` uses a local copy instead, checked the same way.
- **The app**: `/Applications/Dezzi.app` when `/Applications` is writable, or `~/Applications/Dezzi.app` otherwise. Its `Info.plist` and icon are changed and an entry is added (`Contents/Resources/app`, which loads `electron-shell.mjs` from this install). No Mach-O binary is changed or re-signed, so an allow rule for the stock file hashes still matches. Its profile is `~/Library/Application Support/Dezzi/Electron`.
- **Permissions**: a page in the Electron window cannot use the camera, the microphone, your location, or notifications, because Electron has no permission prompt. It gets only the clipboard, full screen, and pointer lock, and only on localhost. Links to external sites open in your default browser.
- **When a security tool blocks Electron**: before changing anything, the installer asks Santa (when installed) about Electron's six executables, then runs Electron once as node to read its version. If Santa has no allow rule, it lists the files and their SHA-256 to request an allow rule. If macOS stops Electron, it says so, removes the download, exits with code 1, and leaves the LaunchAgent untouched (you can still run Dezzi in your browser with `npx dezzi`).

## How the window works

- The start screen and the editor proxies send no `X-Frame-Options` or `frame-ancestors` header (checked in `runtime/`, `server/` and `react-rewrite-cli`), so each one loads directly in an iframe. No reverse proxy is needed. They are all framed on localhost, the host name apps treat as their dev host, and the desk page is on localhost too. That makes every frame same-site with the desk, so an app's `SameSite=Lax` sign-in cookie reaches it.
- Choosing an app in a New tab selects the tab already showing that app's editor and closes the New tab. When no tab shows it, the New tab becomes that editor's tab.
- Choosing another app inside an editor never replaces that editor, which could lose the edits it has not sent. The desk selects the tab already showing the other app, or opens it in a new tab beside this one.
- Each editor has one tab, in one window. As the window opens, an editor tab loads once, on the page its app was last used on: it waits up to 1.5 s for the desk's editor list before it loads anything.
- Tabs are saved per window in the page's storage and mirrored to the desk (`GET`/`PUT /api/tabs?window=<id>`, in `~/Library/Application Support/Dezzi/desk-tabs.json`).
- A tab whose editor stopped is drawn struck through. Click it, press Reload, or open the window on it, and it starts its app's editor again through the start screen (`POST /api/editors/start` on the desk), then loads it. While the app is not running, the tab says so, offers **Start app** whenever Dezzi can start it, and loads the editor once the app answers.
- Shortcuts: ⌘1–9 switch tabs, ⌘T opens a new Home tab, ⌘W closes a tab, ⌘R reloads the active tab, ⇧⌘R reloads the window, ⌘N opens a new window, and ⇧⌘W closes a window.
- Title bar: Electron's `titleBarOverlay` (`height: 38`, traffic lights at `13, 12`) draws the tab strip cleanly in the title bar with no extra window chrome.
- The window follows the Mac's light or dark appearance and switches the whole Mac app together on one 250ms crossfade when toggled from any desk tab.
- One toast shows at a time in the window (`dezzi-desk:toast`).
- The folder button opens the macOS folder picker (`osascript choose folder`) and copies the path to the clipboard (`POST /api/pick-folder`).

## Windows and tabs

- **Widths**: a tab is as wide as its whole name needs while the strip has room; short of room the widest tabs give way down to equal widths and a 72px minimum.
- **New tab** has no close button; its menu, ⌘W, and middle-click still close it.
- **Closing several**: tabs hold their widths while the pointer stays on the strip so each next close button slides under the pointer.
- **Copy address / Rename / Archive**: right-click any tab (or press Shift+F10). Names live in `desk-names.json` beside `desk-tabs.json` and propagate to Home, editor headers, and agent briefs without touching project files.
- **Reorder, pull out, merge**: drag tabs along the strip, down out of the strip into a new window, or onto another window's strip. Reopening restores saved windows via `POST /api/windows/open` (`--window=<url>` handed over Electron's single-instance lock).

## Open in Mac app

An editor in an ordinary browser tab shows an **Open in Mac app** banner at the bottom of its left panel (toggle with ⇧⌘\\). Clicking the banner moves that page into `Dezzi.app`:

1. The editor POSTs its URL to `http://localhost:3454/api/open` (loopback-only CORS).
2. The desk sends the URL to the app window over `GET /api/events?client=app` (holding it up to 60 seconds if the window is launching).
3. The desk runs `/usr/bin/open` on `/Applications/Dezzi.app` to launch or raise the Electron window.
4. The window opens the page in the tab showing that editor, or in a new tab.

## Limits and troubleshooting

- **Homebrew node upgrades**: the plist uses the stable `/opt/homebrew/bin/node` symlink rather than the versioned Cellar path, so `brew upgrade node` needs no reinstall.
- **Offline sheet**: when the desk server is down, `electron-shell.mjs` loads `offlinePage()` directly as a `data:` URL with the command to start it and polls until the desk answers again.
- Logs: `~/Library/Logs/Dezzi/desk.log` (desk) and `start-screen.log` (start screen and editors).
- `launchctl print gui/$(id -u)/dev.dezzi.desk` shows the agent's state and last exit code. `install.mjs --status` prints why the start screen is not answering and which editors it runs.
