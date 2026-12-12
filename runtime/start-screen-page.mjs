/**
 * The start screen document: the product's front door.
 *
 * Until now the only way in was `dezzi --dev 3000` — you had to know
 * the port, the project root and the flag before anything appeared. This page
 * is the replacement, and it is served by the start-screen server before the
 * editing proxy exists, so it has to be one self-contained document: inline
 * style, inline module script, no fetches for anything but its own loopback
 * JSON routes.
 *
 * Everything the script renders from the server — a page title, a folder name,
 * an error sentence — arrives as untrusted string data and is written with
 * `textContent`. That is the whole injection surface of this feature, and it is
 * closed by never building markup from a string.
 */

import fs from "node:fs"

import {
  ACCENT_COLORS,
  DEFAULT_ACCENT,
  accentHex,
  avatar,
  avatarToneDeclarations,
  isAccentId,
  startScreenStyle,
} from "./start-screen-style.mjs"

/**
 * The tab icon, inline for the same reason as the style: the page fetches
 * nothing. The Mac desk serves the same file as desktop/mac/icons/mark.svg.
 */
const FAVICON = `data:image/svg+xml;base64,${fs.readFileSync(new URL("./favicon.svg", import.meta.url)).toString("base64")}`

/** How long the waiting state stays silent before it says what to check. */
const SLOW_MS = 90_000

/** Long enough that a path is typed rather than spelled, short enough to feel live. */
const TYPING_MS = 300

/*
 * The eight accents as the script needs them: the id, the name a swatch and
 * the Appearance header say, and the avatar's tones as declarations for
 * `<html>`'s style. Hex and names only, so the JSON holds no backslash or
 * backtick for the template literal below to eat.
 */
const ACCENTS = ACCENT_COLORS.map(({ id, name, hex }) => ({ id, name, tones: avatarToneDeclarations(hex) }))

/** The accent the page renders in: a stored id it knows, else the default. */
export function pageAccent(stored) {
  return isAccentId(stored) ? stored : DEFAULT_ACCENT
}

const CLIENT = `
${avatar.avatarClientJs()}
const $ = (id) => document.getElementById(id)
const el = {
  form: $("form"), url: $("url"),
  apps: $("apps"), appsNote: $("apps-note"), appsError: $("apps-error"),
  path: $("folder-path"), folderHelp: $("folder-help"), folderError: $("folder-error"),
  scriptRow: $("script-row"), script: $("script"),
  submit: $("submit"), hint: $("hint"), submitError: $("submit-error"),
  waiting: $("waiting"), progress: $("progress"), progressText: $("progress-text"),
  waitingNote: $("waiting-note"), waitingBack: $("waiting-back"), waitingStop: $("waiting-stop"),
  current: $("current"), currentName: $("current-name"), editors: $("editors"),
  currentChange: $("current-change"),
  chooseHead: $("choose-head"), chooseTitle: $("choose-title"), stopped: $("stopped"),
  harnessStatus: $("harness-status"), harnessStatusText: $("harness-status-text"),
  archiveConfirm: $("archive-confirm"), archiveConfirmTitle: $("archive-confirm-title"),
  archiveConfirmDesc: $("archive-confirm-desc"), archiveConfirmCancel: $("archive-confirm-cancel"),
  archiveConfirmDezzi: $("archive-confirm-dezzi"), archiveConfirmRun: $("archive-confirm-run"),
  commandsPanel: $("commands-panel"), commandsTitle: $("commands-panel-title"),
  commandsClose: $("commands-close"), commandsHarnessState: $("commands-harness-state"),
  commandsHarnessText: $("commands-harness-text"), commandsDetect: $("commands-detect"),
  cmdStart: $("cmd-start"), cmdArchive: $("cmd-archive"), cmdRename: $("cmd-rename"),
  commandsStatus: $("commands-status"), commandsError: $("commands-error"),
  commandsCancel: $("commands-cancel"), commandsSave: $("commands-save"),
  recentSection: $("recent-section"), recent: $("recent"), recentAll: $("recent-all"),
  archivedSection: $("archived-section"), archivedToggle: $("archived-toggle"),
  archivedCount: $("archived-count"), archived: $("archived"),
  agentsSection: $("agents-section"), agentsToggle: $("agents-toggle"), agentsCount: $("agents-count"),
  agentsBody: $("agents-body"), agents: $("agents"), agentsError: $("agents-error"), agentsNotes: $("agents-notes"),
  agentsStatus: $("agents-status"),
  waitingAvatar: $("waiting-avatar"),
  menu: $("row-menu"), toast: $("toast"),
}

/*
 * The one piece of help left on the screen, taken from the document rather than
 * written twice — it has to be in the markup so the field is described before a
 * single line of this script has run, and it has to be recoverable here so
 * \`render()\` can put it back after taking it away.
 */
const FOLDER_HELP = el.folderHelp.textContent
// The same, for the compile advice under the wait: an editor that is already
// running compiles nothing, so that wait says none of it.
const WAITING_NOTE = el.waitingNote.textContent

let apps = []      // written only by setApps
// Prototypes edited before that are not running now, newest first, and the
// archived ones (runtime/prototypes.mjs). Written only by setLists.
let recent = []
let archived = []
// Every recent row, past the first few. Not kept: a reload starts short again.
let recentAll = false
// The row the person (or boot) chose, by prototype key. Two rows can share a
// port (a stopped prototype and another folder's), so the port alone cannot say.
let chosenKey = null
let root = null   // { path, info } — the folder the editor will write source into
let devScript = null
// A Start's request is in flight: the button is disabled for it.
let busy = false
// A press is being handled, from its first line: the folder lookup it awaits
// comes before \`busy\`, and a second press in that gap used to start twice.
let submitting = false
let typing = 0
let addressTyping = 0
// Who put the folder in the field: the address it was looked up for, or null
// when the user typed it. Only a looked-up folder follows the address.
let rootFor = null
// The port of a typed address that is up although the list does not show it,
// such as a static server whose root is not a page. It needs no dev script.
let upFor = null
// The latest folder lookup. Each lookup takes the next number, and an answer
// whose number is no longer the latest is dropped: clicking row A then row B,
// A's slower answer used to land last and put A's folder beside B's address.
let lookup = 0
// A Stop on the wait is in flight: an editor that turns ready meanwhile is not
// opened, because the user just asked for it to go away.
let stopping = false

/*
 * WHICH FACE IS UP. One of:
 *
 *   "chooser"  the form: pick a running app, or describe one
 *   "card"     "Continue editing?", the editors already running
 *   "waiting"  a Start on its way up
 *   "lost"     the same wait, after three status reads in a row got no answer
 *
 * \`setFace\` is the one writer. It owns the four faces' \`hidden\` flags, the
 * card's poll, the wait's number and the lost-contact look, so no face leaves
 * one of them behind for the next:
 *
 *   boot --editors running, outside the desk--> card, else chooser
 *   chooser --Start accepted--> waiting
 *   card --Open another app, or the last editor stopped--> chooser
 *   waiting --ready--> the editor (a browser tab leaves; a desk tab: card or chooser)
 *   waiting --it stopped, or Stop--> chooser
 *   waiting --three reads unanswered--> lost --an answer again--> waiting
 *   waiting|lost --Back--> card, else chooser
 *
 * \`data-face\` on <main> says which, for a harness or a test; nothing styles it.
 */
let face = "chooser"
// Which wait is current. Every face but the wait bumps it, so a poll left over
// from a wait the user walked away from can never move the tab later.
let waitId = 0
// The card's poll while an editor on it is still starting.
let currentTimer = 0
const main = document.querySelector("main")

function setFace(next) {
  if (next === "lost" && face === "lost") return
  if (next === "chooser" || next === "card") waitId += 1
  clearTimeout(currentTimer)
  face = next
  main.dataset.face = next
  el.chooseHead.hidden = next !== "chooser"
  el.chooseTitle.hidden = next !== "chooser"
  el.form.hidden = next !== "chooser"
  if (next !== "chooser") {
    closeArchiveConfirm(false)
    closeCommandsPanel(false)
  }
  el.current.hidden = next !== "card"
  el.waiting.hidden = next !== "waiting" && next !== "lost"
  el.progress.classList.toggle("progress--stalled", next === "lost")
  // The avatar thinks while the page waits and looks worried once contact is
  // lost; off the wait it rests, so no loop runs behind a hidden face.
  deAvatar.set(el.waitingAvatar, next === "lost" ? "oops" : next === "waiting" ? "think" : "idle")
  paintAgentsSection()
}

/*
 * INSIDE THE MAC APP THIS PAGE IS A HOME TAB, one frame among tabs that each
 * show an editor. The vendor's socket takes one client, so this frame loading
 * an editor that another tab shows would disconnect that tab and lose its
 * unsent edits. The desk knows which tab shows what, so the page asks it to
 * go rather than going itself. Only a loopback parent is told: the message
 * names a local editor, and no other origin has a use for it.
 */
const DESK_FRAME_PREFIX = "dezzi-desk:"

function deskOrigin() {
  if (!window.name.startsWith(DESK_FRAME_PREFIX)) return null
  const ancestors = window.location.ancestorOrigins
  const origin = ancestors && ancestors.length ? ancestors[0] : null
  if (!origin) return null
  try {
    const parent = new URL(origin)
    const web = parent.protocol === "http:" || parent.protocol === "https:"
    const loopback = parent.hostname === "localhost" || parent.hostname === "127.0.0.1"
    return web && loopback ? parent.origin : null
  } catch {
    return null
  }
}

/*
 * A Home tab in the desk opens on the chooser, never on the "Continue editing?"
 * card. The desk's + button opens a Home tab to add an app, and every running
 * editor is already a tab there or an "Editing" row in the chooser's list, so
 * the card was one more press between + and the list.
 */
const IN_DESK = deskOrigin() !== null

/** Asks the desk to show \`url\`. False outside the desk; the caller navigates. */
function handToDesk(url, { navigate = false } = {}) {
  const target = deskOrigin()
  if (!target) return false
  window.parent.postMessage(
    navigate ? { type: "dezzi-desk:go", url, navigate: true } : { type: "dezzi-desk:go", url },
    target
  )
  return true
}

/*
 * The browser is never told the server's home directory and the API contract is
 * frozen, so the two conventional layouts are recognised by shape. Anything
 * else renders in full, which is correct — only longer.
 */
const HOME = /^(\\/Users\\/[^/]+|\\/home\\/[^/]+|[A-Za-z]:\\\\Users\\\\[^\\\\]+)(?=[/\\\\]|$)/
const tilde = (value) => value.replace(HOME, "~")

function show(node, message) {
  node.textContent = message
  node.hidden = message === ""
}

function clearErrors() {
  for (const node of [el.appsError, el.folderError, el.submitError]) show(node, "")
  markInvalid(null)
}

/**
 * What each input is described by when nothing is wrong with it.
 *
 * \`#folder-path\` has a permanent help line and its own error slot; \`#url\` has
 * neither, which is why it needs the empty string here rather than being left
 * out — "restore what this field normally says" has to have an answer for both
 * or the loop below can only ever add.
 */
const BASE_DESCRIBED_BY = { url: "", "folder-path": "folder-help folder-error" }

/*
 * The field the last refusal was about, tinted, flagged, and POINTED AT THE
 * SENTENCE — and only ever one field.
 *
 * \`aria-invalid\` says a field is wrong. It does not say what is wrong with it;
 * \`aria-describedby\` is the half that does, and the note this function used to
 * carry claimed the association "is already permanent on both inputs". It was
 * permanent on one. \`#url\` — the field that has \`autofocus\`, so the first field
 * anybody lands on — carried none at all, and the three refusals that mark it
 * invalid all write their sentence into \`#submit-error\`, a node it had no
 * relationship with. A reader was told "this field is invalid" and nothing else.
 *
 * So the association is made here, where the field is chosen, rather than
 * written into the markup: the two per-field refusals put their sentence under
 * the folder input, and the three submit-time ones put it in the shared alert
 * at the foot of the form. Which node is describing the field is a fact about
 * WHICH refusal happened, and this is the one function that knows.
 *
 * Clearing the other field on every call is what keeps two red boxes off the
 * screen when the user fixes one and presses again — and now restores its
 * resting description with them, so a field that has been invalid once does not
 * keep pointing at a stale complaint.
 */
function markInvalid(field) {
  for (const node of [el.url, el.path]) {
    const base = BASE_DESCRIBED_BY[node.id]
    if (node === field) {
      node.setAttribute("aria-invalid", "true")
      node.setAttribute("aria-describedby", base ? base + " submit-error" : "submit-error")
    } else {
      node.removeAttribute("aria-invalid")
      if (base) node.setAttribute("aria-describedby", base)
      else node.removeAttribute("aria-describedby")
    }
  }
}

/** A refusal, said under its field and tied to it. Never announced twice. */
function fail(node, field, message) {
  show(node, message)
  markInvalid(field)
  render()
}

/** A typed URL only counts as one of the detected apps if it is loopback. */
function portOf(value) {
  try {
    const url = new URL(/^[a-z]+:\\/\\//i.test(value) ? value : "http://" + value)
    const host = url.hostname.replace(/^\\[|\\]$/g, "")
    if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") return null
    return Number(url.port || (url.protocol === "https:" ? 443 : 80))
  } catch {
    return null
  }
}

const matchedApp = () => {
  const port = portOf(el.url.value.trim())
  return port === null ? null : apps.find((app) => app.port === port) ?? null
}

/*
 * Whether the typed app is already up: a listed row, or an address the folder
 * lookup found answering. Neither needs a dev script, so the hint, the script
 * picker and the press all ask this one question.
 */
const isUp = (app) => app !== null || (upFor !== null && upFor === portOf(el.url.value.trim()))

/** The path of a typed address that names a file page (\`.html\`, or a folder's "/"), or null. */
function filePageOf(value) {
  try {
    const url = new URL(/^[a-z]+:\\/\\//i.test(value) ? value : "http://" + value)
    return url.pathname !== "/" && /(\\/|\\.html?)$/i.test(url.pathname) ? url.pathname : null
  } catch {
    return null
  }
}

/** Whether a typed address names a specific page path, query or fragment rather than a bare origin. */
function hasExplicitPath(value) {
  try {
    const url = new URL(/^[a-z]+:\\/\\//i.test(value) ? value : "http://" + value)
    return url.pathname + url.search + url.hash !== "/"
  } catch {
    return false
  }
}

/*
 * A row's label, with the server's fallback caught before it stutters.
 *
 * \`scanLocalApps\` labels an untitled dev server with its own address — an
 * honest choice there, since the address really is the only thing known about
 * it. But the row then appends the port as a second element, so the fallback
 * rendered as "127.0.0.1:3001:3001". Detected rather than fixed at the source
 * because the same field feeds the in-editor chooser, which has its own
 * fallback chain (packageName, then title, then url) and would lose a rung.
 */
function appName(app) {
  if (app.givenName) return app.givenName
  const folder = folderOf(app)
  if (folder) return folder
  const address = app.url.replace(/^https?:\\/\\//, "")
  return !app.title || app.title === address ? "Untitled app" : app.title
}

/*
 * The project folder names a row before its page title does, by the rule every
 * surface uses (runtime/app-name.mjs). Copies of one template share a title, so
 * four rows read "Studio" and only the port told them apart.
 *
 * A name the person gave the app in the Mac app's tabs (givenName, keyed by
 * folder and port) comes before the folder, because copies of one repository
 * share a folder name too: four worktrees served from their "ui" folder read
 * "ui" four times. The row says what the tab says.
 */
const folderOf = (app) => (app.projectRoot ? app.projectRoot.split(/[\\\\/]+/).filter(Boolean).pop() ?? null : null)

/*
 * The same app, named in PROSE rather than in the row.
 *
 * "Untitled app" works in a list where the port sits in its own column two
 * inches to the right. In a sentence it identifies nothing, and with two
 * untitled servers up the reader has no way to tell which one was meant.
 *
 * It named the bare address for a while, and that was the other half of the
 * same bug rather than a fix: the sentence then said "127.0.0.1:3000" while the
 * row it referred to said "Untitled app", so the one name on screen and the one
 * name in the prose were different strings. Rendering the card against two
 * untitled servers is what surfaced it.
 *
 * So the sentence says what the row says AND the thing the row uses to tell two
 * of them apart, which is the port. A titled app needs none of this and gets
 * its title, unchanged.
 */
function appLabel(app) {
  if (app.givenName) return app.givenName
  if (folderOf(app)) return folderOf(app)
  return app.title && app.title !== app.url.replace(/^https?:\\/\\//, "")
    ? app.title
    : "the untitled app on port " + app.port
}

/*
 * Said in two places — under the button while the folder sits there unusable,
 * and again if the press happens anyway — so it is one string rather than two
 * that drift. The recovery is the whole point of it: the editor cannot start
 * this app, and the user can.
 */
const NO_DEV_SCRIPT = "No dev script in that folder. Start the app yourself, then reload this page."

/*
 * WHAT THE SCREEN KNOWS THAT THE USER CANNOT SEE — and nothing else.
 *
 * This ran to eight sentences, three of which described the screen back to the
 * person looking at it: an empty field said "now the address", two empty fields
 * said "fill in both fields", a filled pair said what the two filled boxes
 * plainly said. Prose that restates the layout is prose the layout already
 * carried, and six of them at once is the wall this pass exists to pull down.
 *
 * What is left is the set of facts that came back from \`/api/project\` and are
 * not on screen anywhere: a folder with no manifest, a framework the editor
 * cannot edit, a project with no script to run, and — the only one that is not
 * a refusal — the COMMAND this button is about to run on the user's machine.
 * That last one stays because spawning a process is the one consequence two
 * text fields and a verb cannot possibly convey.
 *
 * Silence is the answer everywhere else, including the ready-and-already-
 * running case: the row carries a check, the fields carry the address and the
 * folder, and the button says Start editing. A sentence there would only read
 * the screen aloud.
 *
 * Ordered, first match wins, because more than one is true at a time and the
 * rule is that the earliest UNANSWERED question wins: you cannot act on "this
 * folder has no dev script" while you have not said which folder.
 */
function hintFor(app) {
  if (el.url.value.trim() === "" || !root) return ""

  const { name, hasPackageJson, hostFramework } = root.info
  // Both facts below arrive with the folder, a full round-trip before the press
  // that used to be the first place either of them was mentioned. The best
  // error message is the one the screen answers before it is earned.
  if (!hasPackageJson && hostFramework !== "html") return "No package.json or HTML page in that folder. Pick the folder that holds one."
  if (!hostFramework) {
    return name + " is not a React, Angular or plain HTML project, the three kinds the editor supports."
  }
  // An app already up needs no script, so a missing one is not a problem yet.
  if (isUp(app)) return ""
  if (!devScript) return NO_DEV_SCRIPT
  return "Runs npm run " + devScript + ", then opens the editor."
}

/*
 * Which row the fields describe: the row chosen, while the address is still on
 * its port, else the running app on the typed port.
 */
function checkedItem() {
  const port = portOf(el.url.value.trim())
  if (port === null) return null
  const items = [...el.apps.children, ...el.recent.children]
  if (chosenKey !== null) {
    const chosen = items.find((item) => item.dataset.key === chosenKey && Number(item.dataset.port) === port)
    if (chosen) return chosen
  }
  return [...el.apps.children].find((item) => Number(item.dataset.port) === port) ?? null
}

function render() {
  const app = matchedApp()
  const checkedOne = checkedItem()
  for (const list of [el.apps, el.recent]) {
    const rows = [...list.children]
    for (const item of rows) {
      const row = item.querySelector(".app")
      const checked = item === checkedOne
      row.setAttribute("aria-checked", String(checked))
      // Roving tabindex: the group is ONE tab stop, not one per detected app, and
      // the stop is on the chosen row so Tab lands where the eye already is.
      row.tabIndex = checked ? 0 : -1
    }
    // Nothing checked yet — the first row still has to be reachable, or the group
    // is a set of controls Tab cannot get into at all.
    if (rows.length && !list.querySelector('[aria-checked="true"]')) {
      rows[0].querySelector(".app").tabIndex = 0
    }
  }
  // The field is never written from here — it is the one control the user types
  // into, and render() runs on every keystroke.
  const scripts = root ? root.info.devScripts : []
  el.scriptRow.hidden = isUp(app) || scripts.length < 2
  // One label, always. It used to flip between "Start designing" and
  // "Start app & designing" as the user typed — a button that changes identity
  // under the hand reaching for it, and an unparallel construction besides.
  // The one case where the two differ in a way the screen can see — a process
  // about to be spawned — is the hint's, and only that case.
  el.submit.textContent = "Start editing"
  /*
   * Help for a question that has been answered is not help.
   *
   * How to get an absolute path out of Finder is the one thing on this screen a
   * reader cannot work out from the labels, and it is worth two muted lines
   * while the box is empty. The moment the box has a path in it — typed, or
   * written there by a row click, which is the common case whenever anything is
   * running — those two lines are a caption on a solved problem, sitting
   * directly above the button.
   */
  show(el.folderHelp, el.path.value.trim() === "" ? FOLDER_HELP : "")
  // A folder error is a sentence about the field it sits under; the hint would
  // be a second instruction on screen at the same time, pointing elsewhere.
  show(el.hint, el.folderError.hidden ? hintFor(app) : "")
  // Only ever busy. See the note on the button in the document below.
  el.submit.disabled = busy
}

/*
 * WHAT A FAILED REQUEST SAYS, AND WHO IT NAMES.
 *
 * Both sentences here used to be dead ends. "Could not reach the start screen:
 * Failed to fetch" hands the user a browser's internal phrasing and no next
 * step; "The start screen answered 500." hands them an HTTP status. Neither
 * names a recovery, and both name a thing — "the start screen" — that appears
 * nowhere else on the page, so the user cannot tell whether the part that broke
 * is theirs or ours.
 *
 * The replacements name the process they can actually see (the terminal running
 * dezzi), and the one action that resolves each case. The status code
 * stays, in parentheses, because the person who hits a 500 on a developer tool
 * is often the person who can read the stack trace it came from — but it is no
 * longer the whole message.
 *
 * A server-supplied \`error\` still wins when there is one: \`start-screen.mjs\`
 * writes the best copy in this surface and it knows things this function
 * cannot.
 */
const LOST_CONTACT =
  "Lost contact with the editor. Check the terminal it is running in, then reload this page."

async function askServer(path, errorNode, init) {
  let response
  try {
    response = await fetch(path, init)
  } catch {
    show(errorNode, LOST_CONTACT)
    return null
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    show(
      errorNode,
      (data && data.error) ||
        "Something went wrong (HTTP " + response.status + "). Reload this page and try again."
    )
    return null
  }
  return data
}

/** A token for a folder lookup about to start. See \`lookup\`. */
const nextLookup = () => ++lookup

/** The folder a lookup found, unless a later lookup or a keystroke has taken over. */
function adoptProject(token, project) {
  if (token !== lookup) return false
  root = { path: project.path, info: project }
  // Only when it differs, so confirming what was pasted does not move the caret.
  if (el.path.value !== project.path) el.path.value = project.path
  devScript = project.devScripts[0] ?? null
  el.script.replaceChildren()
  for (const name of project.devScripts) {
    const option = document.createElement("option")
    option.value = name
    option.textContent = name
    el.script.append(option)
  }
  if (devScript) el.script.value = devScript
  return true
}

/*
 * The one writer of the list of running apps: the rows, and whether the
 * screen offers the lists as the first of two ways in (\`.has-apps\`).
 */
function setApps(list) {
  apps = list
  el.apps.replaceChildren(...apps.map((app) => appRow(app, "running")))
  el.form.classList.toggle("has-apps", apps.length > 0 || recent.length > 0)
}

/** How many recent rows show before Show all. */
const RECENT_SHOWN = 6

/*
 * The one writer of Recent and Archived. Archived opens and closes for the
 * session (\`ARCHIVED_OPEN\`), and arrives closed: it is the drawer things are
 * put away in, never the task.
 */
function setLists(nextRecent, nextArchived) {
  recent = nextRecent
  archived = nextArchived
  const shown = recentAll ? recent : recent.slice(0, RECENT_SHOWN)
  el.recent.replaceChildren(...shown.map((app) => appRow(app, "recent")))
  el.recentSection.hidden = recent.length === 0
  el.recentAll.hidden = shown.length === recent.length
  el.recentAll.setAttribute("aria-label", "Show all " + recent.length + " recent apps")
  el.archivedSection.hidden = archived.length === 0
  el.archivedCount.textContent = String(archived.length)
  el.archived.replaceChildren(...archived.map(archivedRow))
  showArchived(archived.length > 0 && archivedOpen())
  el.form.classList.toggle("has-apps", apps.length > 0 || recent.length > 0)
}

const ARCHIVED_OPEN = "dezzi.start.archived-open"
function archivedOpen() {
  try {
    return sessionStorage.getItem(ARCHIVED_OPEN) === "1"
  } catch {
    return false
  }
}
function showArchived(open) {
  el.archived.hidden = !open
  el.archivedToggle.setAttribute("aria-expanded", String(open))
}
el.archivedToggle.addEventListener("click", () => {
  const open = el.archived.hidden
  try {
    sessionStorage.setItem(ARCHIVED_OPEN, open ? "1" : "0")
  } catch {
    /* a closed drawer next time is all this costs */
  }
  showArchived(open)
})
el.recentAll.addEventListener("click", () => {
  recentAll = true
  // The first row Show all revealed takes focus, since the control is gone.
  setLists(recent, archived)
  render()
  const next = el.recent.children[RECENT_SHOWN]
  if (next) next.querySelector(".app").focus()
})

/*
 * AGENTS: the local CLI agents Dezzi may start for Send to agent
 * (runtime/local-agents/catalog.mjs), from GET /api/agents. A disclosure built as
 * Archived apps is: closed on arrival, open or closed for the session, its
 * count the connected agents so a closed section still says something. It is
 * not a list of apps, so it stands after the form. The server answered no
 * agent, a 404 from an older server, or no answer: no section, and no error.
 *
 * A row is only for an agent the designer can act on: a name, one state word
 * and its button, Connect or Disconnect. An agent that is not installed, or
 * needs its adapter, never changes from here, so it has no row: those facts
 * are lines under the list (\`paintAgentsSection\`). A press is one POST; the
 * row is patched in place from the answer, so focus stays on the button. A
 * connect can take 15 s: the row says Checking… meanwhile, and its button
 * keeps focus and its Tab stop but takes no second press (aria-disabled and a
 * guard, never disabled). Each button is described by its row's state word,
 * so focus on a checking row says Checking…; the section's status node says
 * a check start and a success (a failure is said by the error line).
 *
 * A failed press puts the server's sentence in the section's one error line,
 * which remembers what it is about (\`agentsErrorAbout\`) and goes when that is
 * gone: at the next press, when the section closes, when a read shows that
 * agent in another state or not at all, and, for lost contact, when a read
 * answers again.
 */
const AGENT_WORDS = { connected: "Connected", off: "Not connected" }
const AGENT_ACTIONS = { connected: "Disconnect", off: "Connect" }
const AGENTS_OPEN = "dezzi.start.agents-open"
// Every agent the server listed, in its order; written by setAgents and by a press's answer.
let agents = []
// Has GET /api/agents ever answered with a list: until then a failure hides the section.
let agentsLoaded = false
// Ids whose POST is out, and of those the connects (the rows that say Checking…).
const agentBusy = new Set()
const agentChecking = new Set()
// What the error line is about: null, { lost: true }, or { id, state } (the
// agent's state when the line was written).
let agentsErrorAbout = null
// Which GET is the latest. A press's answer takes the next number too, so a
// list asked for before the answer cannot land after it and undo it.
let agentsAsk = 0

function agentsOpen() {
  try {
    return sessionStorage.getItem(AGENTS_OPEN) === "1"
  } catch {
    return false
  }
}
function showAgents(open) {
  el.agentsBody.hidden = !open
  el.agentsToggle.setAttribute("aria-expanded", String(open))
}
function setAgentsError(message, about) {
  show(el.agentsError, message)
  agentsErrorAbout = message === "" ? null : about
}
/** Said once by the status node: its text is replaced, never added to. */
function sayAgents(message) {
  el.agentsStatus.textContent = message
}
el.agentsToggle.addEventListener("click", () => {
  const open = el.agentsBody.hidden
  // Closed, the section's failure is over: nothing under it is on screen.
  if (!open) setAgentsError("", null)
  try {
    sessionStorage.setItem(AGENTS_OPEN, open ? "1" : "0")
  } catch {
    /* a closed section next time is all this costs */
  }
  showAgents(open)
  if (open) refreshAgents()
})

/** Connected local AI harness agents, in server order. */
const connectedAgents = () => agents.filter((agent) => agent.state === "connected")
const primaryHarness = () => connectedAgents()[0] ?? null

/** Updates the header harness indicator and any open Harness commands sheet. */
function paintHarnessStatus() {
  const connected = connectedAgents()
  const primary = connected[0] ?? null
  el.harnessStatus.hidden = face !== "chooser" || agents.length === 0
  if (primary) {
    el.harnessStatus.dataset.state = "connected"
    el.harnessStatusText.textContent = connected.length > 1 ? primary.name + " +" + (connected.length - 1) : primary.name
    el.harnessStatus.setAttribute("aria-label", "Local AI harness: " + connected.map((a) => a.name).join(", ") + " connected. Manage agents.")
  } else {
    el.harnessStatus.dataset.state = "off"
    el.harnessStatusText.textContent = "Connect harness"
    el.harnessStatus.setAttribute("aria-label", "No local AI harness connected. Open Agents to connect.")
  }
  if (commandsTarget) paintCommandsHarness()
}

function openAgentsSection() {
  if (el.agentsSection.hidden) return
  try {
    sessionStorage.setItem(AGENTS_OPEN, "1")
  } catch {}
  showAgents(true)
  refreshAgents()
  if (typeof el.agentsSection.scrollIntoView === "function") el.agentsSection.scrollIntoView({ block: "nearest" })
  const firstAction = el.agents.querySelector("button")
  ;(firstAction || el.agentsToggle).focus()
}

el.harnessStatus.addEventListener("click", openAgentsSection)

/** The section's own parts besides the rows: shown or not, the count, the notes. */
function paintAgentsSection() {
  el.agentsSection.hidden = face !== "chooser" || agents.length === 0
  el.agents.hidden = el.agents.children.length === 0
  const connected = connectedAgents().length
  el.agentsCount.textContent = connected + " connected"
  paintHarnessStatus()
  // An agent whose adapter is missing says how to install it, as text that
  // can be selected and copied: the command is the whole answer.
  const notes = agents.filter((agent) => agent.state === "adapter" && agent.needs && agent.needs.package).map((agent) => {
    const note = document.createElement("p")
    note.className = "note agent-note"
    const command = document.createElement("code")
    command.textContent = "npm install -g " + agent.needs.package
    note.append(agent.name + " needs its adapter: ", command)
    return note
  })
  // The agents not on this Mac, together in one line.
  const missing = agents.filter((agent) => agent.state === "missing").map((agent) => agent.name)
  if (missing.length) {
    const line = document.createElement("p")
    line.className = "note"
    line.textContent = "Not installed on this Mac: " + missing.join(", ") + "."
    notes.push(line)
  }
  el.agentsNotes.replaceChildren(...notes)
  el.agentsNotes.hidden = notes.length === 0
}

function agentRow(agent) {
  const item = document.createElement("li")
  item.className = "agent-item"
  item.dataset.id = agent.id
  const name = document.createElement("span")
  name.className = "agent-name"
  const word = document.createElement("span")
  word.className = "agent-state"
  word.id = "agent-state-" + agent.id
  const button = document.createElement("button")
  button.type = "button"
  button.className = "row-action"
  button.setAttribute("aria-describedby", word.id)
  button.addEventListener("click", () => pressAgent(item.dataset.id))
  item.append(name, word, button)
  paintAgentRow(item, agent)
  return item
}

function paintAgentRow(item, agent) {
  const checking = agentChecking.has(agent.id)
  if (checking) item.setAttribute("aria-busy", "true")
  else item.removeAttribute("aria-busy")
  item.querySelector(".agent-name").textContent = agent.name
  const word = item.querySelector(".agent-state")
  word.textContent = checking ? "Checking…" : AGENT_WORDS[agent.state]
  // The version is a quiet fact, there for whoever hovers the word.
  if (agent.version && !checking) word.title = agent.name + " " + agent.version
  else word.removeAttribute("title")
  const button = item.querySelector("button")
  button.textContent = AGENT_ACTIONS[agent.state]
  button.setAttribute("aria-label", AGENT_ACTIONS[agent.state] + " " + agent.name)
  if (agentBusy.has(agent.id)) button.setAttribute("aria-disabled", "true")
  else button.removeAttribute("aria-disabled")
}

const agentItem = (id) => [...el.agents.children].find((item) => item.dataset.id === id) ?? null

/*
 * The one writer of the rows. The same rows in the same order are patched
 * where they are, so a refresh moves no focus and closes nothing; otherwise
 * they are drawn again and focus goes back to the button it was on. A row
 * whose button had focus and that is gone hands focus to the section's
 * control rather than to the page.
 */
function drawAgentRows() {
  const rows = agents.filter((agent) => AGENT_ACTIONS[agent.state])
  const items = [...el.agents.children]
  const same = items.length === rows.length && rows.every((agent, index) => items[index].dataset.id === agent.id)
  if (same) rows.forEach((agent, index) => paintAgentRow(items[index], agent))
  else {
    const focused = el.agents.contains(document.activeElement) ? document.activeElement.closest(".agent-item") : null
    el.agents.replaceChildren(...rows.map(agentRow))
    if (focused) {
      const again = agentItem(focused.dataset.id)
      if (again) again.querySelector("button").focus()
      else el.agentsToggle.focus()
    }
  }
  paintAgentsSection()
}

/** A row whose press is out keeps what it shows; the press's answer patches it. */
function setAgents(list) {
  const fresh = list.filter((agent) => agent && typeof agent.id === "string" && typeof agent.name === "string")
  agents = fresh.map((agent) => (agentBusy.has(agent.id) ? agents.find((old) => old.id === agent.id) ?? agent : agent))
  drawAgentRows()
}

/** The list again, from the server. Read at boot, on opening, and with the lists' refresh. */
async function refreshAgents() {
  const ask = ++agentsAsk
  const response = await fetch("/api/agents", { cache: "no-store" }).catch(() => null)
  const data = response && response.ok ? await response.json().catch(() => null) : null
  if (ask !== agentsAsk) return
  // A failed read after a good one keeps the rows on screen: a refresh never
  // takes the section away from someone using it.
  if (!data || !Array.isArray(data.agents)) return
  const first = !agentsLoaded
  agentsLoaded = true
  // The error line goes once the read shows its cause is gone.
  const about = agentsErrorAbout
  if (about) {
    const now = about.lost ? null : data.agents.find((agent) => agent && agent.id === about.id)
    if (about.lost || !now || now.state !== about.state) setAgentsError("", null)
  }
  setAgents(data.agents)
  if (first) showAgents(agentsOpen())
}

async function pressAgent(id) {
  const before = agents.find((agent) => agent.id === id)
  if (!before || agentBusy.has(id) || !AGENT_ACTIONS[before.state]) return
  const connected = before.state !== "connected"
  // A new press starts over: the last failure is about another moment.
  setAgentsError("", null)
  agentBusy.add(id)
  if (connected) {
    agentChecking.add(id)
    sayAgents("Checking " + before.name + "…")
  } else sayAgents("")
  const item = agentItem(id)
  if (item) paintAgentRow(item, before)
  const response = await fetch("/api/agents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, connected }),
  }).catch(() => null)
  const data = response ? await response.json().catch(() => null) : null
  agentBusy.delete(id)
  agentChecking.delete(id)
  agentsAsk += 1
  // The server's row wins, whatever the status; with none, what it was. A row
  // that says the agent is gone (a 409 after an uninstall) leaves the list.
  const row = data && data.agent && data.agent.id === id ? data.agent : before
  agents = agents.map((agent) => (agent.id === id ? row : agent))
  drawAgentRows()
  // A failure is said by the error line (role="alert"), so the status node is quiet.
  if (response && response.ok) sayAgents(row.name + (connected ? " connected." : " disconnected."))
  else sayAgents("")
  if (!response) setAgentsError(LOST_CONTACT, { lost: true })
  else if (!response.ok) {
    setAgentsError((data && data.error) || "Something went wrong (HTTP " + response.status + "). Reload this page and try again.", { id, state: row.state })
  }
}

/*
 * A RADIO, NOT A TOGGLE, and the distinction is what the row actually does.
 *
 * These were \`<button aria-pressed>\`, which a screen reader announces as
 * "toggle button, pressed" — a promise of independent on/off per row. Picking
 * one un-picks every other, which is a single choice, which is \`role="radio"\`
 * in a \`radiogroup\`. The wrong role is not a cosmetic mismatch: it tells a
 * non-visual user that three switches are available when there is one question.
 *
 * It stays a \`<button>\` element under the role so the press, the focus ring and
 * the disabled handling all remain the platform's.
 *
 * Beside it, never inside it (a button cannot hold a button), sits the row's
 * More button. The item around the two takes the click, so a press anywhere on
 * the row but More chooses it.
 */
// Prototype keys currently running a Start server job from the overflow menu.
const startingKeys = new Set()

function appRow(app, kind) {
  const item = document.createElement("div")
  item.className = "app-item"
  item.dataset.port = String(app.port)
  item.dataset.key = app.key || ""
  item.dataset.kind = kind
  const row = document.createElement("button")
  row.type = "button"
  row.className = "app"
  row.dataset.port = String(app.port)
  row.setAttribute("role", "radio")
  row.setAttribute("aria-checked", "false")
  row.tabIndex = -1
  const name = document.createElement("span")
  name.className = "app-name"
  name.textContent = appName(app)
  name.title = appName(app)
  row.append(name)
  if (app.editor) {
    const open = document.createElement("span")
    open.className = "app-open"
    open.textContent = "Editing"
    row.append(open)
  } else if (kind === "recent" && (app.starting || startingKeys.has(app.key))) {
    const busyWord = document.createElement("span")
    busyWord.className = "app-busy"
    busyWord.textContent = "Starting…"
    row.append(busyWord)
  }
  if (kind === "recent") {
    const idle = document.createElement("span")
    idle.className = "sr-only"
    idle.textContent = ", not running"
    row.append(idle)
  }
  const port = document.createElement("span")
  port.className = "app-port"
  port.textContent = ":" + app.port
  const check = document.createElement("span")
  check.className = "app-check"
  check.setAttribute("aria-hidden", "true")
  check.append(checkIcon())
  row.append(port, check)
  item.append(row, moreButton(app, kind))
  item.addEventListener("click", (event) => {
    if (event.target.closest(".app-more, .app-rename")) return
    chooseApp(app)
  })
  return item
}

/*
 * THE ROW'S ACTIONS, one More button per row. Stopped rows offer Start server
 * first; every prototype offers Rename app, Archive branch, and Harness commands.
 */
function rowActionsFor(app, kind) {
  const hasKey = Boolean(app.key && app.projectRoot)
  const isStarting = Boolean(app.starting || startingKeys.has(app.key))
  const list = []
  if (kind === "recent") {
    list.push({
      id: "start-server",
      label: isStarting ? "Starting server…" : "Start server",
      enabled: () => hasKey && !isStarting,
      run: () => startServerApp(app),
    })
  }
  list.push(
    {
      id: "rename",
      label: "Rename app",
      enabled: () => hasKey,
      run: () => renameApp(app),
    },
    {
      id: "archive",
      label: "Archive branch",
      danger: true,
      enabled: () => hasKey,
      run: () => requestArchiveBranch(app),
    },
    { sep: true },
    {
      id: "commands",
      label: "Harness commands…",
      enabled: () => hasKey,
      run: () => openCommandsPanel(app),
    }
  )
  return list
}

const SVG = "http://www.w3.org/2000/svg"
/** Crisp 14px check glyph for the selected row, drawn in currentColor. */
function checkIcon() {
  const svg = document.createElementNS(SVG, "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("width", "14")
  svg.setAttribute("height", "14")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("fill", "none")
  const path = document.createElementNS(SVG, "path")
  path.setAttribute("d", "M3.25 8.5 6.5 11.75 12.75 4.5")
  path.setAttribute("stroke", "currentColor")
  path.setAttribute("stroke-width", "1.75")
  path.setAttribute("stroke-linecap", "round")
  path.setAttribute("stroke-linejoin", "round")
  svg.append(path)
  return svg
}
/** Phosphor's DotsThree, regular, the More glyph every surface of the product uses. */
function dotsIcon() {
  const svg = document.createElementNS(SVG, "svg")
  svg.setAttribute("viewBox", "0 0 256 256")
  svg.setAttribute("width", "16")
  svg.setAttribute("height", "16")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("fill", "currentColor")
  for (const cx of [60, 128, 196]) {
    const dot = document.createElementNS(SVG, "circle")
    dot.setAttribute("cx", String(cx))
    dot.setAttribute("cy", "128")
    dot.setAttribute("r", "16")
    svg.append(dot)
  }
  return svg
}

function moreButton(app, kind) {
  const button = document.createElement("button")
  button.type = "button"
  button.className = "app-more"
  button.setAttribute("aria-label", "More actions for " + appName(app))
  button.setAttribute("aria-haspopup", "menu")
  button.setAttribute("aria-expanded", "false")
  button.append(dotsIcon())
  button.addEventListener("click", (event) => {
    event.stopPropagation()
    if (menuFor === button) closeMenu(true)
    else openMenu(button, app, kind)
  })
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    event.preventDefault()
    openMenu(button, app, kind, event.key === "ArrowUp" ? -1 : 0)
  })
  return button
}

let menuFor = null
function openMenu(button, app, kind, focusIndex = 0) {
  closeMenu(false)
  menuFor = button
  button.setAttribute("aria-expanded", "true")
  el.menu.setAttribute("aria-label", "Actions for " + appName(app))
  const nodes = rowActionsFor(app, kind).map((action) => {
    if (action.sep) {
      const sep = document.createElement("div")
      sep.className = "menu-sep"
      sep.setAttribute("role", "separator")
      return sep
    }
    const item = document.createElement("button")
    item.type = "button"
    item.className = action.danger ? "menu-item menu-item--danger" : "menu-item"
    item.setAttribute("role", "menuitem")
    item.tabIndex = -1
    item.dataset.action = action.id
    item.textContent = action.label
    if (!action.enabled(app)) item.setAttribute("aria-disabled", "true")
    item.addEventListener("click", () => {
      if (item.getAttribute("aria-disabled") === "true") return
      closeMenu(true)
      action.run(app)
    })
    return item
  })
  el.menu.replaceChildren(...nodes)
  el.menu.hidden = false
  placeMenu(button)
  const items = [...el.menu.querySelectorAll('[role="menuitem"]')]
  const target = items[(focusIndex + items.length) % items.length]
  if (target) target.focus()
}

function placeMenu(button) {
  const card = main.getBoundingClientRect()
  const at = button.getBoundingClientRect()
  const width = el.menu.offsetWidth
  const height = el.menu.offsetHeight
  const gap = 4
  const inset = 8
  const left = Math.max(inset, Math.min(at.right - card.left - width, card.width - width - inset))
  let top = at.bottom - card.top + gap
  if (top + height > card.height - inset) top = at.top - card.top - gap - height
  el.menu.style.left = left + "px"
  el.menu.style.top = Math.max(inset, top) + "px"
}

function closeMenu(restoreFocus) {
  if (!menuFor) return
  const button = menuFor
  menuFor = null
  el.menu.hidden = true
  el.menu.replaceChildren()
  button.setAttribute("aria-expanded", "false")
  if (restoreFocus && button.isConnected) button.focus()
}

el.menu.addEventListener("keydown", (event) => {
  const items = [...el.menu.querySelectorAll('[role="menuitem"]')]
  if (!items.length) return
  const from = items.indexOf(document.activeElement)
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (step !== undefined) {
    event.preventDefault()
    items[(from + step + items.length) % items.length].focus()
  } else if (event.key === "Home" || event.key === "End") {
    event.preventDefault()
    items[event.key === "Home" ? 0 : items.length - 1].focus()
  } else if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
  } else if (event.key === "Tab") {
    closeMenu(true)
  }
})
document.addEventListener("pointerdown", (event) => {
  if (!menuFor || el.menu.contains(event.target) || menuFor.contains(event.target)) return
  closeMenu(false)
})
for (const list of [el.apps, el.recent]) list.addEventListener("scroll", () => closeMenu(false))
// A resize moves the card under the menu, so the menu follows its button.
window.addEventListener("resize", () => {
  if (menuFor) placeMenu(menuFor)
})

/*
 * An archived app's row: its name, its port, and Restore. Not a radio: an
 * archived app is put away, and choosing it is restoring it first.
 */
function archivedRow(app) {
  const item = document.createElement("li")
  item.className = "archived-item"
  item.dataset.key = app.key
  const name = document.createElement("span")
  name.className = "app-name"
  name.textContent = appName(app)
  name.title = appName(app)
  item.append(name)
  /*
   * One quiet word before the port, where the row says what is true of it
   * now. No line under the name: list rows carry none. Still running: the
   * archive could not stop an editor or dev server something else keeps up
   * (a terminal, a task, another Dezzi); the port beside it says where,
   * so the word names no cause it cannot know.
   */
  const state = app.missing ? "Folder missing" : app.running ? "Still running" : null
  if (state) {
    const word = document.createElement("span")
    word.className = "app-idle"
    word.textContent = state
    item.append(word)
  }
  const port = document.createElement("span")
  port.className = "app-port"
  port.textContent = ":" + app.port
  // In the trailing slot every row reserves (a running row's More sits
  // there), so this row's port lines up with the ports above it.
  const restore = document.createElement("button")
  restore.type = "button"
  restore.className = "row-restore"
  restore.textContent = "Restore"
  restore.setAttribute("aria-label", "Restore " + appName(app))
  restore.addEventListener("click", () => restoreApp(app, null, restore))
  item.append(port, restore)
  return item
}

/** POSTs JSON to this screen: the answer, or \`{ error }\` with the sentence to show. */
async function post(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (!response) return { error: LOST_CONTACT }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    return { error: (data && data.error) || "Something went wrong (HTTP " + response.status + "). Reload this page and try again." }
  }
  return data || {}
}

/** Every row on the two lists, in reading order: \`[{ app, kind, item }]\`. */
function listedRows() {
  const pair = (node, kind, list) => [...node.children].map((item, index) => ({ app: list[index], kind, item }))
  return [...pair(el.apps, "running", apps), ...pair(el.recent, "recent", recent)]
}

/** Polls a start-screen chore job until done or failed. */
async function pollActionJob(jobId, { onTick, onDone, onError } = {}) {
  const step = async () => {
    const response = await fetch("/api/prototypes/action?id=" + encodeURIComponent(jobId), { cache: "no-store" }).catch(() => null)
    const job = response && response.ok ? await response.json().catch(() => null) : null
    if (!job) {
      if (onError) onError(LOST_CONTACT)
      return
    }
    if (job.state === "running") {
      if (onTick) onTick(job)
      setTimeout(step, 500)
      return
    }
    if (job.state === "done") {
      if (onDone) onDone(job)
    } else if (onError) {
      onError(job.message || "Action failed.")
    }
  }
  setTimeout(step, 250)
}

/*
 * START SERVER from the overflow menu on a stopped prototype. Uses saved
 * commands.startServer, else the project's detected dev script, else asks the
 * connected local AI harness to determine and save the command.
 */
async function startServerApp(app) {
  if (!app || !app.key || startingKeys.has(app.key)) return
  startingKeys.add(app.key)
  setLists(recent, archived)
  render()
  const data = await post("/api/prototypes/action", { key: app.key, action: "startServer" })
  if (data.error) {
    startingKeys.delete(app.key)
    setLists(recent, archived)
    render()
    openCommandsPanel(app, data.error)
    return
  }
  if (data.alreadyRunning) {
    startingKeys.delete(app.key)
    showToast(appName(app) + " is already running on :" + app.port + ".")
    await refreshLists()
    return
  }
  showToast(
    data.mode === "harness" && data.agentName
      ? data.agentName + " is finding how to start " + appName(app) + "…"
      : "Starting " + appName(app) + "…"
  )
  if (data.jobId) {
    pollActionJob(data.jobId, {
      onDone: async (job) => {
        startingKeys.delete(app.key)
        showToast(job.message || "Started " + appName(app) + " on :" + app.port + ".")
        await refreshLists()
      },
      onError: async (message) => {
        startingKeys.delete(app.key)
        setLists(recent, archived)
        render()
        showToast(message, {
          label: "Commands",
          ariaLabel: "Edit harness commands for " + appName(app),
          run: () => openCommandsPanel(app),
        })
        await refreshLists()
      },
    })
  } else {
    startingKeys.delete(app.key)
    await refreshLists()
  }
}

/*
 * ARCHIVE BRANCH: when a local AI harness is connected or an archiveBranch
 * command is set, confirm once before running the git branch archive and hiding
 * the app in Dezzi. When disconnected with no saved command, hide in Dezzi
 * immediately with Undo.
 */
let archiveConfirmTarget = null
function closeArchiveConfirm(restoreFocus) {
  const prev = archiveConfirmTarget
  archiveConfirmTarget = null
  el.archiveConfirm.hidden = true
  if (restoreFocus && prev) {
    const row = listedRows().find((entry) => entry.app.key === prev.key)
    if (row) row.item.querySelector(".app-more").focus()
  }
}

function requestArchiveBranch(app) {
  closeCommandsPanel(false)
  const harness = primaryHarness()
  const savedCmd = app.commands && app.commands.archiveBranch
  if (!harness && !savedCmd) {
    archiveApp(app, { mode: "dezzi" })
    return
  }
  archiveConfirmTarget = app
  const label = appName(app)
  el.archiveConfirmTitle.textContent = app.branch
    ? "Archive branch " + app.branch + "?"
    : "Archive branch for " + label + "?"
  el.archiveConfirmDesc.replaceChildren()
  if (savedCmd) {
    const code = document.createElement("code")
    code.textContent = savedCmd
    el.archiveConfirmDesc.append("Runs ", code, " and hides " + label + " in Dezzi.")
  } else {
    el.archiveConfirmDesc.textContent =
      harness.name + " checks git status, safely archives " + (app.branch ? "branch " + app.branch : "the branch for " + label) + ", and hides " + label + " in Dezzi."
  }
  el.archiveConfirm.hidden = false
  if (typeof el.archiveConfirm.scrollIntoView === "function") el.archiveConfirm.scrollIntoView({ block: "nearest" })
  el.archiveConfirmCancel.focus()
}

el.archiveConfirmCancel.addEventListener("click", () => closeArchiveConfirm(true))
el.archiveConfirmDezzi.addEventListener("click", () => {
  const target = archiveConfirmTarget
  closeArchiveConfirm(false)
  if (target) archiveApp(target, { mode: "dezzi" })
})
el.archiveConfirmRun.addEventListener("click", () => {
  const target = archiveConfirmTarget
  closeArchiveConfirm(false)
  if (target) archiveApp(target, { mode: "harness" })
})

/*
 * HARNESS COMMANDS: view, edit, or auto-detect per-prototype commands
 * (Start server, Archive branch, Rename app) using the connected local AI harness.
 */
let commandsTarget = null
/** appKey -> { key, jobId } for active Detect jobs, scoped per prototype. */
const activeDetectJobs = new Map()
const isCommandsDetecting = () => Boolean(commandsTarget && activeDetectJobs.has(commandsTarget.key))

function paintCommandsHarness() {
  const harness = primaryHarness()
  const detecting = isCommandsDetecting()
  if (harness) {
    el.commandsHarnessState.dataset.state = "connected"
    el.commandsHarnessText.textContent = harness.name + " connected"
    el.commandsDetect.textContent = detecting ? "Detecting…" : "Detect with " + harness.name
    if (detecting) el.commandsDetect.setAttribute("aria-disabled", "true")
    else el.commandsDetect.removeAttribute("aria-disabled")
  } else {
    el.commandsHarnessState.dataset.state = "off"
    el.commandsHarnessText.textContent = "No local AI harness connected"
    el.commandsDetect.textContent = "Connect harness"
    el.commandsDetect.removeAttribute("aria-disabled")
  }
}

function closeCommandsPanel(restoreFocus) {
  const prev = commandsTarget
  commandsTarget = null
  el.commandsPanel.hidden = true
  show(el.commandsStatus, "")
  show(el.commandsError, "")
  if (restoreFocus && prev) {
    const row = listedRows().find((entry) => entry.app.key === prev.key)
    if (row) row.item.querySelector(".app-more").focus()
  }
}

function openCommandsPanel(app, notice = "") {
  closeArchiveConfirm(false)
  commandsTarget = app
  const cmds = app.commands || {}
  el.commandsTitle.textContent = "Harness commands · " + appName(app)
  el.cmdStart.value = cmds.startServer || ""
  el.cmdStart.placeholder = app.devScript ? "npm run " + app.devScript : "pnpm dev --port " + app.port
  el.cmdArchive.value = cmds.archiveBranch || ""
  el.cmdArchive.placeholder = app.branch ? "git worktree remove . && git branch -d " + app.branch : "git branch -d feature-branch"
  el.cmdRename.value = cmds.renameApp || ""
  el.cmdRename.placeholder = "git branch -m new-name"
  show(el.commandsStatus, "")
  show(el.commandsError, notice)
  paintCommandsHarness()
  el.commandsPanel.hidden = false
  if (typeof el.commandsPanel.scrollIntoView === "function") el.commandsPanel.scrollIntoView({ block: "nearest" })
  el.cmdStart.focus()
}

el.commandsClose.addEventListener("click", () => closeCommandsPanel(true))
el.commandsCancel.addEventListener("click", () => closeCommandsPanel(true))
el.commandsDetect.addEventListener("click", async () => {
  if (!commandsTarget || isCommandsDetecting()) return
  const harness = primaryHarness()
  if (!harness) {
    closeCommandsPanel(false)
    openAgentsSection()
    return
  }
  const target = commandsTarget
  const jobRef = { key: target.key, jobId: null }
  activeDetectJobs.set(target.key, jobRef)
  show(el.commandsError, "")
  show(el.commandsStatus, harness.name + " is inspecting " + appName(target) + "…")
  paintCommandsHarness()
  const data = await post("/api/prototypes/commands", { key: target.key, detect: true, agentId: harness.id })
  const isCurrentJob = () => activeDetectJobs.get(target.key) === jobRef
  const clearJob = () => {
    if (isCurrentJob()) activeDetectJobs.delete(target.key)
  }
  if (data.error) {
    clearJob()
    if (commandsTarget === target) {
      show(el.commandsStatus, "")
      show(el.commandsError, data.error)
      paintCommandsHarness()
    }
    return
  }
  if (data.jobId) {
    jobRef.jobId = data.jobId
    pollActionJob(data.jobId, {
      onTick: (job) => {
        if (commandsTarget === target && isCurrentJob() && job.statusText) show(el.commandsStatus, job.statusText)
      },
      onDone: (job) => {
        clearJob()
        if (job.commands) {
          target.commands = job.commands
          if (commandsTarget === target) {
            el.cmdStart.value = job.commands.startServer || ""
            el.cmdArchive.value = job.commands.archiveBranch || ""
            el.cmdRename.value = job.commands.renameApp || ""
          }
        }
        if (commandsTarget === target) {
          show(el.commandsStatus, job.message || "Detected commands.")
          paintCommandsHarness()
        } else {
          showToast(job.message || "Detected commands for " + appName(target) + ".")
        }
      },
      onError: (message) => {
        clearJob()
        if (commandsTarget === target) {
          show(el.commandsStatus, "")
          show(el.commandsError, message)
          paintCommandsHarness()
        } else {
          showToast(message)
        }
      },
    })
  } else {
    clearJob()
    if (commandsTarget === target) paintCommandsHarness()
  }
})

el.commandsSave.addEventListener("click", async () => {
  if (!commandsTarget) return
  const target = commandsTarget
  show(el.commandsError, "")
  const payload = {
    startServer: el.cmdStart.value.trim(),
    archiveBranch: el.cmdArchive.value.trim(),
    renameApp: el.cmdRename.value.trim(),
  }
  el.commandsSave.disabled = true
  const data = await post("/api/prototypes/commands", { key: target.key, commands: payload })
  el.commandsSave.disabled = false
  if (data.error) {
    show(el.commandsError, data.error)
    return
  }
  target.commands = data.commands || {
    startServer: payload.startServer || null,
    archiveBranch: payload.archiveBranch || null,
    renameApp: payload.renameApp || null,
  }
  closeCommandsPanel(true)
  showToast("Saved commands for " + appName(target) + ".")
})

/*
 * ARCHIVE: hides the prototype in Dezzi, stops its editor/server, and when
 * \`mode === "harness"\` runs the saved archiveBranch command or delegates git
 * branch archiving to the connected local AI harness.
 */
async function archiveApp(app, { mode = "dezzi" } = {}) {
  const rows = listedRows()
  const at = rows.findIndex((row) => row.app === app)
  if (at === -1) return
  const wasChosen = rows[at].item.querySelector(".app").getAttribute("aria-checked") === "true"
  const harness = primaryHarness()
  const data =
    mode === "harness"
      ? await post("/api/prototypes/action", {
          key: app.key,
          action: "archiveBranch",
          mode: "harness",
          ...(harness ? { agentId: harness.id } : {}),
        })
      : await post("/api/prototypes/archive", { key: app.key })
  if (data.error) {
    showToast(data.error)
    return
  }
  const sameList = (row) => row && row.kind === rows[at].kind
  const next = sameList(rows[at + 1]) ? rows[at + 1] : sameList(rows[at - 1]) ? rows[at - 1] : rows.find((row, index) => index !== at) ?? null
  setApps(apps.filter((other) => other.key !== app.key))
  setLists(
    recent.filter((other) => other.key !== app.key),
    [{ ...app, editor: null, archivedAt: Date.now() }, ...archived.filter((other) => other.key !== app.key)]
  )
  if (!apps.length) show(el.appsNote, "No dev server is running.")
  if (wasChosen) {
    if (next) chooseApp(next.app)
    else forgetChoice()
  }
  render()
  const landing = next && [...listedRows()].find((row) => row.app === next.app)
  if (landing) landing.item.querySelector(".app-more").focus()
  else el.url.focus()
  const name = data.name || appName(app)
  if (data.pending && data.jobId) {
    showToast(
      data.mode === "harness" && data.agentName
        ? data.agentName + " is archiving " + (data.branch || name) + "…"
        : "Archiving branch for " + name + "…"
    )
    pollActionJob(data.jobId, {
      onDone: async (job) => {
        showToast(job.message || "Archived branch for " + name + ".")
        await refreshLists()
      },
      onError: async (message) => {
        showToast(message)
        await refreshLists()
      },
    })
    return
  }
  const reopen = data.stopped ? data.editor : null
  const note =
    agentsLoaded && !primaryHarness() && !(app.commands && app.commands.archiveBranch)
      ? "Archived " + name + " in Dezzi. Connect a harness to archive git branches."
      : "Archived " + name + "."
  showToast(note, { label: "Undo", name, run: () => restoreApp(app, reopen) })
  await refreshLists()
}

/*
 * RENAME: works everywhere (Mac app and browser tabs). The row's name turns
 * into an inline field; Enter or blur saves, Escape cancels, and empty or the
 * folder's own name restores the folder name. Updates the Mac desk live when
 * inside it, saves to the shared name store via POST /api/prototypes/action,
 * and runs any saved renameApp harness command.
 */
function renameApp(app) {
  const row = listedRows().find((entry) => entry.app === app)
  if (!row) return
  const target = deskOrigin()
  const name = row.item.querySelector(".app-name")
  const at = name.getBoundingClientRect()
  const base = row.item.getBoundingClientRect()
  const field = document.createElement("input")
  field.className = "app-rename"
  field.value = appName(app)
  field.maxLength = 80
  field.spellcheck = false
  field.placeholder = folderOf(app) || ""
  field.setAttribute("aria-label", "App name")
  field.style.left = at.left - base.left - 5 + "px"
  field.style.top = at.top - base.top + at.height / 2 - 13 + "px"
  field.style.width = Math.max(120, at.width + 10) + "px"
  let done = false
  const finish = (save) => {
    if (done) return
    done = true
    const hadFocus = document.activeElement === field
    field.remove()
    name.classList.remove("renaming")
    if (save) {
      const value = field.value.trim().slice(0, 80)
      const folder = folderOf(app)
      const given = value && value !== folder ? value : null
      if (given !== (app.givenName || null)) {
        const picked = "Picked " + appLabel(app) + " for you."
        app.givenName = given
        if (el.appsNote.textContent === picked) show(el.appsNote, "Picked " + appLabel(app) + " for you.")
        if (target) {
          window.parent.postMessage({ type: "dezzi-desk:rename", app: app.projectRoot + "|" + app.port, name: given || "", folder }, target)
        }
        if (app.key) {
          post("/api/prototypes/action", { key: app.key, action: "renameApp", name: given || "" }).then((res) => {
            if (res && res.pending && res.jobId) {
              pollActionJob(res.jobId, {
                onDone: (job) => showToast(job.message || "Renamed app to " + appName(app) + "."),
                onError: (message) => showToast(message),
              })
            }
          }).catch(() => {})
        }
        name.textContent = appName(app)
        name.title = appName(app)
        row.item.querySelector(".app-more").setAttribute("aria-label", "More actions for " + appName(app))
      }
    }
    if (hadFocus) row.item.querySelector(".app-more").focus()
  }
  field.addEventListener("keydown", (event) => {
    event.stopPropagation()
    if (event.key === "Enter") {
      event.preventDefault()
      finish(true)
    } else if (event.key === "Escape") {
      event.preventDefault()
      finish(false)
    }
  })
  field.addEventListener("blur", () => finish(true))
  name.classList.add("renaming")
  row.item.append(field)
  field.focus()
  field.select()
}

/** The fields emptied, when the chosen row went and no row is left to take it. */
function forgetChoice() {
  nextLookup()
  chosenKey = null
  root = null
  devScript = null
  rootFor = null
  el.url.value = ""
  el.path.value = ""
  show(el.appsNote, apps.length ? "" : "No dev server is running.")
}

/*
 * RESTORE, from Archived or from an Undo. \`reopen\` starts the editor an
 * archive stopped. The lists are asked for again afterwards, because only the
 * server knows whether the app is running now.
 */
async function restoreApp(app, reopen, button) {
  if (button) button.disabled = true
  const data = await post("/api/prototypes/restore", reopen ? { key: app.key, reopen } : { key: app.key })
  if (data.error) {
    if (button) button.disabled = false
    showToast(data.error)
    return
  }
  const focusedHere = button && button === document.activeElement
  const after = button ? button.closest("li").nextElementSibling ?? button.closest("li").previousElementSibling : null
  setLists(recent, archived.filter((other) => other.key !== app.key))
  showToast("Restored " + (data.name || appName(app)) + ".")
  if (focusedHere) (after ? after.querySelector("button") : el.archivedToggle.hidden ? el.url : el.archivedToggle).focus()
  await refreshLists()
}

/**
 * The three lists again, from the server, keeping the choice. \`busy\` says,
 * when the answer lands, that the person is in the middle of something the
 * new rows would take away; the answer is then dropped.
 */
async function refreshLists(busy = () => false) {
  const data = await askServer("/api/apps", el.appsError)
  if (!data || busy()) return false
  const focused = document.activeElement
  const keep = focused && focused.closest ? focused.closest(".app-item") : null
  const keepKey = keep ? keep.dataset.key : null
  const keepMore = Boolean(focused && focused.classList && focused.classList.contains("app-more"))
  setApps(data.apps || [])
  setLists(data.recent || [], data.archived || [])
  if (apps.length) show(el.appsNote, el.appsNote.textContent === "No dev server is running." ? "" : el.appsNote.textContent)
  else show(el.appsNote, "No dev server is running.")
  render()
  if (keepKey !== null) {
    const again = [...listedRows()].find((row) => row.item.dataset.key === keepKey)
    if (again) again.item.querySelector(keepMore ? ".app-more" : ".app").focus()
  }
  return true
}

/*
 * The lists follow what was done elsewhere. An archive, an Undo, a restore or
 * a rename from a tab's menu happens in the desk, not here, and this screen
 * kept listing the app under Running apps until it acted itself. The desk
 * says so (dezzi-desk:apps); a window or tab coming back says nothing,
 * so focus and visibility ask too, at most once in REFRESH_GAP_MS. No poll:
 * the screen asks only when something may have changed. A refresh gives way
 * while the person is in a row's menu or renaming one, also when that began
 * while the answer was out (a click into the frame focuses it, then opens a
 * menu): new rows would leave the menu acting on a row that is gone.
 */
const REFRESH_GAP_MS = 1500
let refreshedAt = Date.now()
const listBusy = () =>
  !el.menu.hidden || !el.archiveConfirm.hidden || !el.commandsPanel.hidden || Boolean(document.querySelector(".app-rename"))
async function refreshSoon(force) {
  if (listBusy()) return
  const now = Date.now()
  if (!force && now - refreshedAt < REFRESH_GAP_MS) return
  refreshedAt = now
  // An agent installed or connected elsewhere shows up on the same occasions.
  refreshAgents()
  // A dropped answer is no refresh: the next focus asks again.
  if (!(await refreshLists(listBusy))) refreshedAt = 0
}
window.addEventListener("message", (event) => {
  const data = event.data
  if (!data || (data.type !== "dezzi-desk:apps" && data.type !== "dezzi-desk:toast")) return
  if (!IN_DESK || event.origin !== deskOrigin()) return
  // The desk showed a toast of its own, or answers for the one it shows: one
  // of the two stays (deskToast).
  if (data.type === "dezzi-desk:toast") deskToast(data)
  else refreshSoon(data.force !== false)
})

/*
 * ACCENT: this page renders in the stored accent (\`data-de-accent\` on \`<html>\`,
 * absent for the default, and the avatar's tones in its style), and the
 * stylesheet holds every accent's roles. The accent picker lives in the
 * editor's Changes tab (Settings); inside the Mac app the desk forwards picks
 * here over \`dezzi-desk:accent\`, so Home re-colors live without a reload.
 */
const ACCENTS = ${JSON.stringify(ACCENTS)}
const DEFAULT_ACCENT = ${JSON.stringify(DEFAULT_ACCENT)}
const accentOf = (id) => ACCENTS.find((entry) => entry.id === id)

function applyAccent(id) {
  const accent = accentOf(id)
  if (!accent) return
  const root = document.documentElement
  if (id === DEFAULT_ACCENT) root.removeAttribute("data-de-accent")
  else root.setAttribute("data-de-accent", id)
  for (const declaration of accent.tones.split(";")) {
    const at = declaration.indexOf(":")
    root.style.setProperty(declaration.slice(0, at), declaration.slice(at + 1))
  }
}

window.addEventListener("message", (event) => {
  const data = event.data
  if (!data || data.type !== "dezzi-desk:accent") return
  if (!IN_DESK || event.origin !== deskOrigin() || !accentOf(data.accent)) return
  applyAccent(data.accent)
})

window.addEventListener("focus", () => refreshSoon(false))
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshSoon(false)
})

/*
 * THE TOAST, one at a time, at the foot of the window: what an action did,
 * and its Undo. About six seconds, paused while the pointer or the focus is on
 * it, and Escape dismisses it. The region is in the document from the first
 * paint, so the sentence is announced when it lands.
 */
const TOAST_MS = 6000
let toastTimer = 0
let toastLeft = TOAST_MS
let toastSince = 0
let toastHeld = { pointer: false, focus: false }
/*
 * One toast in the Mac app's window between this page and the desk. Each
 * tells the other when it shows one, with when it showed (shownAt) and
 * whether it has an action, and one of the two stays: the one with an action
 * when only one has it, so a newer plain toast never drops an Undo (round 6
 * review m4), else the newer, by each side's stamp (review S2: two messages
 * that crossed dropped both). The plain one an Undo beat waits, and shows
 * when the Undo goes ("gone"). The winner answers once (reply), so the loser
 * goes on both sides even when the messages crossed.
 *
 * The hold for the desk's Undo (deskActionUntil) is set only while that Undo
 * is the toast on screen, an Undo that goes always says "gone", even one a
 * newer toast replaced or one on a page that unloads, and the hold lasts one
 * toast plus a margin: a hold that outlived its toast swallowed every toast
 * after it, "Restored …" included (round 6 re-review N1). Stamps use the wall
 * clock every frame shares; a frame's monotonic clock stops in sleep (N7).
 */
let toastHasAction = false
let toastShownAt = 0
let toastMessage = null
let deskActionUntil = 0
let waitingToast = null
const ACTION_HOLD_MAX = 15000
const clock = () => Date.now()

function tellDeskToast(fact) {
  const desk = deskOrigin()
  if (desk) window.parent.postMessage({ type: "dezzi-desk:toast", ...fact }, desk)
}

function deskToast(data) {
  if (data.gone) {
    deskActionUntil = 0
    showWaitingToast()
    return
  }
  const theirs = { shownAt: Number.isFinite(data.shownAt) ? data.shownAt : Infinity, action: data.action === true }
  const hold = theirs.action ? Date.now() + ACTION_HOLD_MAX : 0
  if (!el.toast.firstChild) {
    deskActionUntil = hold
    return
  }
  const mine = { shownAt: toastShownAt, action: toastHasAction }
  // A tie goes to the desk, as the desk counts it.
  const deskWins = theirs.action !== mine.action ? theirs.action : theirs.shownAt >= mine.shownAt
  if (deskWins) {
    deskActionUntil = hold
    if (theirs.action && !mine.action) waitingToast = toastMessage
    dismissToast(true)
  } else {
    // Mine stays and the desk's goes, so nothing of the desk's holds the place.
    deskActionUntil = 0
    if (!data.reply) tellDeskToast({ ...mine, reply: true })
  }
}

function showWaitingToast() {
  if (waitingToast === null || toastHasAction || Date.now() < deskActionUntil) return
  const message = waitingToast
  waitingToast = null
  showToast(message)
}

function showToast(message, action = null) {
  if (!action && ((toastHasAction && el.toast.firstChild) || Date.now() < deskActionUntil)) {
    waitingToast = message
    return
  }
  // A new Undo is newer than the desk's, so the desk's goes and holds nothing;
  // a newer one of the desk's says so after this (re-review N1).
  if (action) deskActionUntil = 0
  waitingToast = null
  clearTimeout(toastTimer)
  const box = document.createElement("div")
  box.className = "toast"
  const words = document.createElement("span")
  words.className = "toast-text"
  words.textContent = message
  box.append(words)
  if (action) {
    const undo = document.createElement("button")
    undo.type = "button"
    undo.className = "toast-action"
    undo.textContent = action.label
    undo.setAttribute("aria-label", action.ariaLabel || (action.label + " archiving " + action.name))
    undo.addEventListener("click", async () => {
      undo.disabled = true
      // The Undo is spent: what it says next takes the place at once.
      toastHasAction = false
      tellDeskToast({ gone: true })
      await action.run()
    })
    box.append(undo)
  }
  box.addEventListener("pointerenter", () => holdToast("pointer", true))
  box.addEventListener("pointerleave", () => holdToast("pointer", false))
  box.addEventListener("focusin", () => holdToast("focus", true))
  box.addEventListener("focusout", (event) => {
    if (!box.contains(event.relatedTarget)) holdToast("focus", false)
  })
  const hadFocus = el.toast.contains(document.activeElement)
  el.toast.replaceChildren(box)
  document.body.classList.add("has-toast")
  toastHeld = { pointer: false, focus: false }
  toastLeft = TOAST_MS
  toastHasAction = Boolean(action)
  toastShownAt = clock()
  toastMessage = action ? null : message
  runToast()
  if (hadFocus) el.url.focus()
  // In the Mac app the desk draws its toasts at the same foot of the window,
  // and two at once overlapped: the newer one replaces the older, both ways.
  tellDeskToast({ shownAt: toastShownAt, action: Boolean(action) })
}

function runToast() {
  clearTimeout(toastTimer)
  toastSince = Date.now()
  toastTimer = setTimeout(dismissToast, toastLeft)
}

function holdToast(why, on) {
  if (!el.toast.firstChild) return
  const held = toastHeld.pointer || toastHeld.focus
  toastHeld[why] = on
  const holding = toastHeld.pointer || toastHeld.focus
  if (holding && !held) {
    clearTimeout(toastTimer)
    toastLeft = Math.max(1000, toastLeft - (Date.now() - toastSince))
  } else if (!holding && held) runToast()
}

// quiet: the desk's toast took the place. The desk still hears "gone" for an
// Undo, so a hold it set for it never outlives it.
function dismissToast(quiet = false) {
  clearTimeout(toastTimer)
  if (!el.toast.firstChild) return
  const hadFocus = el.toast.contains(document.activeElement)
  const hadAction = toastHasAction
  toastHasAction = false
  el.toast.replaceChildren()
  document.body.classList.remove("has-toast")
  if (hadFocus) el.url.focus()
  if (hadAction) tellDeskToast({ gone: true })
  if (!quiet) showWaitingToast()
}

// A page that unloads with its Undo up takes the Undo with it.
window.addEventListener("pagehide", () => {
  if (toastHasAction && el.toast.firstChild) tellDeskToast({ gone: true })
})

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return
  if (!el.commandsPanel.hidden) {
    event.preventDefault()
    closeCommandsPanel(true)
  } else if (!el.archiveConfirm.hidden) {
    event.preventDefault()
    closeArchiveConfirm(true)
  } else if (!menuFor && el.toast.firstChild) {
    dismissToast()
  }
})

/*
 * Arrow keys move the choice, which is what a radiogroup owes a keyboard.
 *
 * In a radiogroup the arrows do not merely move focus — they move the SELECTION
 * with it, so arrowing down the list is the same gesture as clicking down it.
 * Home and End go to the ends. Everything else, including Tab, is left to the
 * browser: one stop in, one stop out, which is the whole point of the roving
 * tabindex \`render()\` maintains.
 */
function arrowKeys(list) {
  list.addEventListener("keydown", (event) => {
    const rows = [...list.querySelectorAll(".app")]
    const from = rows.indexOf(event.target)
    if (from === -1) return
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key]
    let to = -1
    if (step !== undefined) to = (from + step + rows.length) % rows.length
    else if (event.key === "Home") to = 0
    else if (event.key === "End") to = rows.length - 1
    else return
    event.preventDefault()
    rows[to].focus()
    rows[to].click()
  })
}
arrowKeys(el.apps)
arrowKeys(el.recent)

/*
 * The row says nothing about where its source is, so whatever folder is in the
 * field belongs to the app that was picked before it. Left standing, Start is
 * enabled and the editor boots pointed at THIS server with THAT app's source
 * tree — every edit written into the wrong project. Clearing it costs the path
 * being typed again; leaving it costs the other project.
 *
 * The sentence is only said when something was actually taken away. A field
 * that was already empty is the ordinary first-load state, and the hint under
 * the button already asks for the folder. When it is said it points at the
 * field, because typing a path there is now the only way to close the gap it
 * reports.
 */
function forgetProject(app) {
  nextLookup()
  const had = root !== null || el.path.value.trim() !== ""
  root = null
  devScript = null
  el.path.value = ""
  if (!had) return
  // "below" was wrong, and then "Type the path to its folder" was redundant:
  // the sentence sits under the field it is about, and that field is now empty
  // and flagged. What it has to carry is the half that is not visible — WHY the
  // box it is under went blank.
  show(el.folderError, "Cannot tell where " + appLabel(app) + " keeps its code.")
  markInvalid(el.path)
}

async function chooseApp(app) {
  clearErrors()
  /*
   * "Picked Host App for you" outlives the pick it describes, otherwise.
   *
   * It is written once, by \`boot()\`, and stayed on screen while the user
   * clicked down the list — so the note under the rows named the first app
   * while the check mark two rows above it sat on something else. A sentence
   * disagreeing with the control it points at is worse than no sentence, and a
   * choice the user made themselves needs no announcement at all: they watched
   * it happen. \`boot()\` writes its own note after this returns.
   */
  show(el.appsNote, "")
  // A path in the field is the page the user asked for, and it is theirs to
  // keep as long as it is a page of the app being clicked. Row to row it is a
  // page of the app they just left, so it goes with the origin.
  const same = apps.includes(app)
    ? matchedApp() === app
    : chosenKey === app.key && portOf(el.url.value.trim()) === app.port
  if (!same) el.url.value = app.url
  chosenKey = app.key ?? null
  // A recent row is not running, whatever an earlier typed address found.
  if (!apps.includes(app)) upFor = null
  if (app.projectRoot) {
    const token = nextLookup()
    if (root && root.path !== app.projectRoot) {
      root = null
      devScript = null
    }
    const data = await askServer("/api/project?path=" + encodeURIComponent(app.projectRoot), el.folderError)
    // Another row, a typed folder, or a typed address took over meanwhile.
    if (token !== lookup) return false
    if (data && adoptProject(token, data.project)) {
      rootFor = portOf(app.url)
      if (app.devScript && data.project.devScripts.includes(app.devScript)) {
        // Started again the way Dezzi last started it.
        devScript = app.devScript
        el.script.value = devScript
      }
      // A plain HTML recent row has no dev script to run: if a shared static
      // server already answers on its port, Start can attach directly instead
      // of blocking on "No dev script".
      if (!apps.includes(app) && data.project.hostFramework === "html" && !devScript) {
        const probe = await fetch("/api/app-folder?url=" + encodeURIComponent(app.url))
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null)
        if (token !== lookup) return false
        if (probe && probe.running) upFor = portOf(app.url)
      }
    }
  } else {
    rootFor = portOf(app.url)
    forgetProject(app)
  }
  render()
  return true
}

/*
 * The folder follows the address, unless the user typed the folder.
 *
 * Only a row click used to fill the folder in. The screen clicks the first row
 * on its own at boot, so typing or pasting the address of a different app left
 * THAT row's folder in the field: Start then proxied the typed app and wrote
 * its edits into the other project. A folder the user typed is theirs and stays.
 *
 * An address that names a file page is looked up by that page, even on a
 * listed port: one static server can serve many folders on one port, and
 * only the page says which of them this is.
 */
async function followAddress({ retry = false } = {}) {
  const typed = el.url.value.trim()
  const port = portOf(typed)
  const page = filePageOf(typed)
  const key = page === null ? port : port + page
  if (port === null || (key === rootFor && (!retry || root !== null))) return
  if (rootFor === null && el.path.value.trim() !== "") return
  const app = matchedApp()
  if (app && page === null && app.projectRoot) return chooseApp(app)
  const token = nextLookup()
  const data = await askServer("/api/app-folder?url=" + encodeURIComponent(typed), el.folderError)
  // Typed on while that was in flight; the later keystroke owns the field.
  if (!data || token !== lookup || el.url.value.trim() !== typed) return
  rootFor = key
  upFor = data.running ? port : null
  if (data.project) adoptProject(token, data.project)
  else forgetProject(app ?? { port, url: "http://127.0.0.1:" + port, title: "" })
  render()
}

/*
 * The typed path, resolved once the typing stops.
 *
 * This is how a project folder is named. A native folder panel used to sit
 * beside this field; it was dropped, because it put a second, slower way to say
 * the same thing on screen — one that also had to be built three times, once
 * per desktop, and could open behind the browser window with nothing on the
 * page to explain where it had gone.
 *
 * What is left has to carry the cases the panel used to: a project the machine
 * will not name for itself — a dev server whose cwd macOS refuses to report —
 * is reachable only by saying where it is. Finder's Copy as Pathname, the
 * shell's pwd, and a folder dragged onto a terminal all produce exactly what
 * this field takes, which is what makes that a fair trade rather than a loss.
 */
async function resolveTyped() {
  const value = el.path.value.trim()
  if (value === "") return
  if (!/^([/~]|[A-Za-z]:[\\\\/])/.test(value)) {
    // Said as a shape rather than as a verb: the old wording was "Paste the
    // folder's full path", which tells a user who is typing that they are doing
    // the wrong thing, and it named only the POSIX form though the test below
    // accepts ~ and a Windows drive letter too.
    fail(el.folderError, el.path, "That is not a full path. It should start with / or ~.")
    return
  }
  const token = nextLookup()
  const data = await askServer("/api/project?path=" + encodeURIComponent(value), el.folderError)
  // Typed on while that was in flight; the later keystroke owns the field.
  if (!data || token !== lookup || el.path.value.trim() !== value) return
  if (!data.project.isDirectory) {
    fail(el.folderError, el.path, "No folder at that path. Check the spelling.")
    return
  }
  adoptProject(token, data.project)
  render()
}

el.path.addEventListener("input", () => {
  clearErrors()
  // Anything already adopted is stale the moment the path changes, so the
  // screen goes back to asking for a folder rather than starting the wrong one,
  // and a lookup still in flight for a row no longer gets to fill it in.
  nextLookup()
  root = null
  devScript = null
  rootFor = null
  render()
  clearTimeout(typing)
  typing = setTimeout(resolveTyped, ${TYPING_MS})
})

el.url.addEventListener("input", () => {
  clearErrors()
  chosenKey = null
  render()
  clearTimeout(addressTyping)
  addressTyping = setTimeout(followAddress, ${TYPING_MS})
})
el.script.addEventListener("change", () => {
  devScript = el.script.value
  render()
})

/**
 * What the server says is running right now, or null if it would not say.
 * With an id, what it says about that one editor.
 */
async function readStatus(id) {
  const path = id ? "/api/status?id=" + encodeURIComponent(id) : "/api/status"
  const response = await fetch(path).catch(() => null)
  return response && response.ok ? await response.json().catch(() => null) : null
}

/** Every live editor the server is running: \`editors\` on \`/api/status\`. */
const editorsOf = (status) => (status && Array.isArray(status.editors) ? status.editors : [])

/*
 * Where an editor's app lives, as one line: its address and its folder.
 * \`projectRoot\` is guarded on its own, because \`tilde(undefined)\` throws inside
 * \`boot()\` before \`/api/apps\` is ever requested, which used to leave the page
 * stuck on "Looking for dev servers…" with no error anywhere.
 */
function whereOf(editor) {
  const address = editor.appUrl ? editor.appUrl.replace(/^https?:\\/\\//, "") : ""
  if (!editor.projectRoot) return address
  return address ? address + " · " + tilde(editor.projectRoot) : tilde(editor.projectRoot)
}

/*
 * One running editor: its name (only when the heading does not already say
 * it), where it lives, and its two actions. Several entries means several
 * Continue links on one screen, so each control's accessible name carries the
 * app's name as well as its visible verb.
 */
function editorEntry(editor, named) {
  const item = document.createElement("li")
  item.className = "editor"
  item.dataset.id = editor.id ?? ""
  const label = editor.givenName || editor.name || "this app"
  const text = document.createElement("div")
  text.className = "editor-text"
  if (named) {
    const name = document.createElement("span")
    name.className = "editor-name"
    name.textContent = editor.givenName || editor.name || "Untitled app"
    name.title = name.textContent
    text.append(name)
  }
  const where = document.createElement("p")
  where.className = "note"
  where.textContent = whereOf(editor)
  if (where.textContent) text.append(where)
  const actions = document.createElement("div")
  actions.className = "editor-actions"
  if (editor.state === "ready" && editor.url) {
    const go = document.createElement("a")
    go.className = "primary"
    go.href = editor.url
    go.textContent = "Continue"
    go.dataset.action = "continue"
    go.setAttribute("aria-label", "Continue editing " + label)
    // A real link, so a browser tab can still open it in another tab or copy
    // it. Only a plain click inside the desk becomes a request to the desk.
    go.addEventListener("click", (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      if (handToDesk(editor.url)) event.preventDefault()
    })
    actions.append(go)
  } else {
    // Said where Continue will be, so the entry does not change shape when it
    // arrives. The card polls until it does.
    const starting = document.createElement("span")
    starting.className = "editor-starting"
    starting.textContent = "Starting…"
    actions.append(starting)
  }
  if (editor.id) {
    const stop = document.createElement("button")
    stop.type = "button"
    stop.className = "ghost"
    stop.textContent = "Stop"
    stop.dataset.action = "stop"
    stop.setAttribute("aria-label", "Stop " + label)
    stop.addEventListener("click", () => stopEditor(editor.id, stop))
    actions.append(stop)
  }
  item.append(text, actions)
  return item
}

/*
 * The two faces of this card. Only one is ever up: what is running, or the form
 * for choosing what should be. The form stays built underneath either way, so
 * "Open another app" is one click rather than a second boot.
 *
 * Redrawn on every poll, so the focused control is found again by the entry it
 * belongs to and what it does.
 */
function showCurrent(status) {
  const editors = editorsOf(status)
  const one = editors.length === 1
  const only = one ? editors[0].givenName || editors[0].name : null
  el.currentName.textContent = only ? "Continue editing " + only + "?" : "Continue editing?"
  const focused = document.activeElement
  const keep = el.editors.contains(focused)
    ? { id: focused.closest("li").dataset.id, action: focused.dataset.action }
    : null
  el.editors.replaceChildren(...editors.map((editor) => editorEntry(editor, !one)))
  if (keep) {
    const item = [...el.editors.children].find((node) => node.dataset.id === keep.id)
    const again = item && [...item.querySelectorAll("[data-action]")].find((node) => node.dataset.action === keep.action)
    ;(again || el.currentName).focus()
  }
  setFace("card")
  if (editors.some((editor) => editor.state !== "ready")) currentTimer = setTimeout(refreshCurrent, 1000)
}

/** The card again, from the server, while it is the face that is up. */
async function refreshCurrent() {
  if (face !== "card") return
  const status = await readStatus()
  if (!status || face !== "card") return
  if (editorsOf(status).length) showCurrent(status)
  else showChooser()
}

/*
 * Stop is the one way an editor ends on purpose. It acts at once, with no
 * confirmation: the app's own dev server keeps running and its notes stay in
 * the browser, so starting it again from the list below loses nothing.
 */
/** Asks the server to stop one editor: "" when it is gone, else what went wrong. */
async function askStop(id) {
  const response = await fetch("/api/stop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }),
  }).catch(() => null)
  if (!response) return LOST_CONTACT
  // A 404 is an editor that had already gone, which is what Stop asked for.
  if (response.ok || response.status === 404) return ""
  const data = await response.json().catch(() => null)
  return (data && data.error) || "Could not stop that editor (HTTP " + response.status + "). Reload this page and try again."
}

async function stopEditor(id, button) {
  button.disabled = true
  show(el.stopped, "")
  show(el.stopped, await askStop(id))
  // The list's markers are about editors, so the stopped one loses its own.
  setApps(apps.map((app) => (app.editor && app.editor.id === id ? { ...app, editor: null } : app)))
  render()
  const status = await readStatus()
  if (editorsOf(status).length) {
    showCurrent(status)
    // The control that had focus went with its entry.
    if (!el.editors.contains(document.activeElement)) el.currentName.focus()
  } else showChooser()
}

function showChooser() {
  setFace("chooser")
  el.url.focus()
}

/*
 * The card when anything is running, else the chooser. False when it fell back
 * to the chooser, which a desk Home tab always does. Focus goes to the card's
 * heading because the control that had it was on the face just hidden.
 */
async function showRunning() {
  const status = IN_DESK ? null : await readStatus()
  if (!editorsOf(status).length) {
    showChooser()
    return false
  }
  showCurrent(status)
  el.currentName.focus()
  return true
}

/*
 * Where a Start ends. A browser tab becomes the editor. A desk tab asks the
 * desk, which either turns this tab into the editor or selects the tab that
 * already shows it; in case it does neither, the chooser is left up, where
 * that app's row says Editing.
 */
function openEditor(url, { navigate = false } = {}) {
  if (!handToDesk(url, { navigate })) {
    location.replace(url)
    return
  }
  busy = false
  render()
  showRunning()
}

el.currentChange.addEventListener("click", () => {
  show(el.stopped, "")
  showChooser()
})

/*
 * PRESSING START IS HOW YOU FIND OUT WHAT IS MISSING.
 *
 * The button used to carry \`disabled\` for every unanswered field, which is the
 * arrangement this whole flow was hardest to use under: a disabled control
 * leaves the tab order, takes no hover, and explains nothing — so a first-time
 * user on a cold boot faced two empty boxes and a grey rectangle, with no way
 * to ask it what it wanted. It is enabled now, and this guard is the trade:
 * press it with a gap and the gap gets the focus and the sentence.
 *
 * Focus moves as well as the text changing, because an announcement alone still
 * leaves a sighted keyboard user to hunt for which of two fields is meant, and
 * \`#hint\` is a \`role="status"\` at the bottom of the form rather than beside
 * either one.
 */
el.form.addEventListener("submit", async (event) => {
  event.preventDefault()
  if (busy || submitting) return
  submitting = true
  try {
    await submit()
  } finally {
    submitting = false
  }
})

async function submit() {
  clearErrors()
  // An address pasted and submitted at once has not had its folder looked up,
  // and a previous lookup that found nothing may succeed once the app is up.
  clearTimeout(addressTyping)
  await followAddress({ retry: true })

  /*
   * The field takes the focus and the tint, so the sentence no longer has to
   * say where to go or what to press next — both used to end "…then press
   * Start editing", which names the button the user just pressed.
   */
  if (el.url.value.trim() === "") {
    el.url.focus()
    fail(el.submitError, el.url, "Add the address the app runs on.")
    return
  }
  if (!root) {
    el.path.focus()
    fail(el.submitError, el.path, "Add the folder the app’s code is in.")
    return
  }
  const app = matchedApp()
  const up = isUp(app)
  if (!up && !devScript) {
    el.path.focus()
    fail(el.submitError, el.path, NO_DEV_SCRIPT)
    return
  }

  const typedUrl = el.url.value.trim()
  const navigate = hasExplicitPath(typedUrl)
  const script = up ? null : devScript
  busy = true
  render()

  let response
  try {
    response = await fetch("/api/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: typedUrl, projectRoot: root.path, devScript: script }),
    })
  } catch {
    busy = false
    render()
    show(el.submitError, LOST_CONTACT)
    return
  }

  const data = await response.json().catch(() => null)
  if (!response.ok) {
    busy = false
    render()
    show(
      el.submitError,
      (data && data.error) ||
        "Could not start that app (HTTP " + response.status + "). Check the terminal the editor is running in."
    )
    return
  }
  // An editor started outside this screen has no id here to ask about, and
  // needs no wait: it is already up at the address the answer carries.
  if (data && data.existing && !data.id && data.url) {
    openEditor(data.url, { navigate })
    return
  }
  // An app whose editor already runs gets that editor back, not a second one,
  // and the wait below is then only as long as one status read.
  const name = (app && appLabel(app)) || folderOf({ projectRoot: root.path }) || "your app"
  waitForEditor(data && data.id, name, Boolean(data && data.existing), script, navigate)
}

/*
 * A first Next.js compile routinely runs past thirty seconds, so this state has
 * no deadline. It keeps polling forever and, once it is clearly slow, says
 * where to look instead of failing into a dead end.
 *
 * This is also the one path that still moves the tab by itself, and it should:
 * whoever pressed Start asked to go there. A tab that merely loaded this URL
 * gets the card above instead. Inside the desk it asks the desk instead; see
 * \`openEditor\`.
 */
function waitForEditor(id, name, existing, script, navigate = false) {
  setFace("waiting")
  show(el.stopped, "")
  const heading = existing
    ? "Opening " + name + "…"
    : script
      ? "Starting your app…"
      : "Starting the editor…"
  el.progressText.textContent = heading
  show(el.waitingNote, existing ? "" : WAITING_NOTE)
  /*
   * Stop is for the editor this press is starting. An editor that was already
   * running may be open in another tab, and opening it is no reason to end it.
   */
  el.waitingStop.hidden = existing
  el.waitingStop.disabled = false
  el.waitingStop.dataset.id = id || ""
  el.waitingStop.setAttribute("aria-label", "Stop " + name)
  stopping = false
  const wait = ++waitId
  /*
   * Focus follows the content, because the node that HAD it is now hidden.
   *
   * Hiding the form while the submit button holds focus drops the caret on
   * \`<body>\`, and with the form gone the page then had zero tab stops: a
   * keyboard user who pressed Start was stranded with nothing to tab to and no
   * way out but a browser reload, which nothing on screen suggested. The
   * heading takes it instead, which also makes the \`role="status"\` text the
   * first thing a screen reader reads on arrival.
   */
  el.progress.focus()
  const startedAt = Date.now()
  // Three misses in a row is a server that has gone away rather than a slow
  // one. Said once, and not repeated over itself on every subsequent poll.
  let misses = 0
  const poll = async () => {
    // Asked about this press's editor by id: other editors are running too,
    // and their readiness says nothing about this one.
    if (wait !== waitId) return
    const data = await readStatus(id)
    if (wait !== waitId) return
    if (stopping) {
      setTimeout(poll, 500)
      return
    }
    if (data && data.ready) {
      openEditor(data.url, { navigate })
      return
    }
    // It died on the way up. The chooser is still here, so this is a sentence
    // to read and another go, not a page that polls for a process nobody runs.
    if (data && data.stopped) {
      busy = false
      render()
      showChooser()
      show(el.stopped, data.stopped)
      return
    }
    misses = data === null ? misses + 1 : 0
    const slow = Date.now() - startedAt > ${SLOW_MS}
    // An answer again: the wait was only interrupted, and says so no longer.
    if (misses === 0 && face === "lost") {
      setFace("waiting")
      el.progressText.textContent = heading
      show(el.stopped, "")
      show(el.waitingNote, existing ? "" : WAITING_NOTE)
    }
    /*
     * Contact lost, said where a failure is said and not as a footnote.
     *
     * This wrote \`LOST_CONTACT\` into \`#waiting-note\` alone, which is muted
     * grey — so the screen sat there with a heading reading "Starting your
     * app…" and a pulsing dot, and a sentence underneath in the colour of a
     * tip saying the thing had stopped answering. Rendering that state is what
     * showed it: the two halves of the screen were telling the reader opposite
     * things, and the confident one was louder.
     *
     * The heading changes with it, the dot stops, and the sentence moves to
     * \`#stopped\`, which is \`role="alert"\` and drawn as an error. The note
     * keeps the instruction, because the alert says what happened and the note
     * is where this screen says what to do about it.
     */
    if (misses >= 3) {
      setFace("lost")
      el.progressText.textContent = "Lost contact with the editor"
      show(el.stopped, LOST_CONTACT)
      // Emptied rather than written: \`LOST_CONTACT\` above already names the
      // terminal and the reload, and this note used to say both again three
      // lines below it. One failure, said once.
      show(el.waitingNote, "")
    }
    else if (slow) {
      show(el.waitingNote, "Still working. A first compile can take several minutes.")
    }
    setTimeout(poll, 500)
  }
  poll()
}

/*
 * The two ways out of the wait.
 *
 * Back ends the WAITING and leaves the start alone: the card comes up with the
 * editor still starting on it, and it gains its Continue there when it is
 * ready. The tab no longer moves by itself, because the person pressing this
 * said they wanted to do something else. Inside the desk, where a Home tab
 * never shows the card, or once the editor has already gone, the chooser comes
 * back with a sentence saying the app may still be starting.
 */
el.waitingBack.addEventListener("click", async () => {
  waitId += 1
  busy = false
  render()
  show(el.stopped, "")
  if (!(await showRunning())) show(el.stopped, "Stopped waiting. Your app may still be starting. Check your terminal.")
})

/*
 * Stop ends the START: the server stops the editor this press asked for, and
 * the chooser comes back with nothing to report. If the server will not stop
 * it, the wait goes on and says why.
 */
el.waitingStop.addEventListener("click", async () => {
  const id = waitId
  stopping = true
  el.waitingStop.disabled = true
  show(el.stopped, "")
  const problem = await askStop(el.waitingStop.dataset.id)
  stopping = false
  el.waitingStop.disabled = false
  if ((face !== "waiting" && face !== "lost") || waitId !== id) return
  if (problem === "") {
    busy = false
    render()
    showChooser()
    return
  }
  show(el.stopped, problem)
  // Disabling the button may have dropped focus on <body>.
  el.waitingStop.focus()
})

async function boot() {
  // Asked before the scan, which costs a second and a half: a tab that comes
  // back to this URL to reach a running editor should not wait on discovery.
  const status = await readStatus()
  // Wrapped, because showCurrent reads into a payload this route does not
  // constrain. A throw here used to take the app scan down with it and leave
  // the page on "Looking for dev servers…" with no error anywhere on screen.
  try {
    if (editorsOf(status).length && !IN_DESK) showCurrent(status)
    else if (status && status.stopped) show(el.stopped, status.stopped)
  } catch {
    show(el.stopped, "Could not read what is running. Pick an app below to start one.")
  }

  const data = await askServer("/api/apps", el.appsError)
  /*
   * "I found nothing" and "I could not look" are different sentences, and the
   * page used to say the first one whenever the second was true.
   *
   * A failed scan falls back to an empty list, which then rendered "Nothing is
   * running yet" directly beside an error saying the scan had not run. Two
   * contradictory statements stacked, and the wrong one is the dangerous one:
   * it sends the user to start an app that may already be up, on a port that is
   * already taken.
   */
  const scanned = data !== null
  setApps((data && data.apps) || [])
  setLists((data && data.recent) || [], (data && data.archived) || [])
  /*
   * THE SECOND WAY IN IS ONLY AN ALTERNATIVE WHEN THERE IS A FIRST.
   *
   * This class is what makes the screen's structure say the thing its prose
   * used to: with dev servers up there are two ways to answer — pick a row, or
   * describe an app yourself — and the heading over the list and the "or" rule
   * above the fields are both on. With nothing running there is one way, so
   * both of those disappear and the fields are simply what the card is.
   *
   * It starts off, which is the state the first paint is in: the list is empty
   * and the note says the scan is still running. Turning it on when rows
   * actually arrive (\`setApps\`) is the same moment the rows appear, so nothing
   * moves twice.
   */
  show(
    el.appsNote,
    apps.length
      ? ""
      : scanned
        ? "No dev server is running."
        : "Could not check what is running."
  )
  /*
   * A choice made FOR the user is said out loud.
   *
   * Auto-selecting the first app writes two fields and arms the button, and the
   * only thing that used to mark it was a row tint measuring 1.44:1. Someone
   * with three dev servers up could not see which one the big blue button was
   * about to proxy. The row now carries a check glyph and an accent edge, and
   * this sentence names the app the screen settled on — the address and the
   * folder it also wrote are in the two boxes below it, so naming those here
   * as well was the screen reading itself out.
   */
  if (apps.length && el.url.value.trim() === "") {
    /*
     * The first app with no editor yet. Several apps run at once now, so a
     * person who reaches this list past the card is adding another one, and
     * an app already open is a Continue away on the card. When every app is
     * open there is nothing to add, and the first row is as good as any.
     */
    const first = apps.find((app) => !app.editor) ?? apps[0]
    const kept = await chooseApp(first)
    // "Choose another row if that is not the one" used to follow this, and the
    // rows it refers to are directly above it, each one a control that says so
    // by being one. What is NOT visible is that the screen chose, so that is
    // all this says — and only while its pick stands: a click that landed
    // first is the user's choice, not the screen's.
    if (kept && apps.length > 1) show(el.appsNote, "Picked " + appLabel(first) + " for you.")
  } else render()
}

/*
 * UPDATES. The server checks GitHub on its own (runtime/updater.mjs); this
 * shows what it found and runs the update on one press. The update restarts
 * the server under this page, so the page follows it through the gap and
 * reloads once the server answers with the new commit.
 *
 * THE BANNER is one state, worked out by \`bannerOf\` from the server's answer
 * and the press:
 *
 *   "hidden"      nothing to say: up to date, not checked yet, a check that
 *                 failed (being offline is not news), no updater
 *   "offered"     an update is available; or blocked, with why and no button
 *   "failed"      the update failed: its sentence, and Try again
 *   "updating"    the server says updating (its step); and from the press on,
 *                 whatever else it says — a check still answering, or the
 *                 state from before the press — until it says otherwise
 *   "restarting"  the files are new and the server restarts; the page
 *                 reloads when the server answers with another commit
 *
 *   hidden|offered|failed --press--> updating (the button stays disabled)
 *   updating --"updated"--> restarting --another commit answers--> reload
 *   updating|restarting --"error" during the update--> failed (button usable)
 *   updating --"current" (nothing new after all)--> hidden
 *
 * One poll, \`pollUpdate\`: every second while updating or restarting, every
 * five seconds until the server's first check is in, else every ten minutes.
 */
const update = {
  root: $("update"), pulse: $("update-pulse"), title: $("update-title-text"), changes: $("update-changes"),
  note: $("update-note"), error: $("update-error"), actions: $("update-actions"), apply: $("update-apply"),
}
const CHANGES_LISTED = 3
// The commit this page was served from, once known: the restart is over when
// the server reports another one.
let updateFrom = null
// From the press until the reload, a failure, or nothing to update after all.
let applying = false
let restarting = false
let updateTimer = 0
// Which poll is the loop: a press starts it over, and an older one still
// waiting on its answer then stops there.
let updatePoll = 0

async function readUpdate() {
  const response = await fetch("/api/update", { cache: "no-store" }).catch(() => null)
  if (!response || !response.ok) return null
  return response.json().catch(() => null)
}

const plural = (n, one, many) => n + " " + (n === 1 ? one : many)

/** Pure update-banner transition returning { banner, applying, restarting, updateFrom }. */
function nextUpdateBanner(prev, status) {
  let { applying: nextApplying, restarting: nextRestarting, updateFrom: nextFrom } = prev
  const state = status && status.state
  if (nextRestarting && status && status.running && nextFrom && status.running !== nextFrom) {
    return { banner: "reload", applying: nextApplying, restarting: nextRestarting, updateFrom: nextFrom }
  }
  if (!nextRestarting && status && status.running) nextFrom = status.running
  if (state === "updated") {
    return { banner: "restarting", applying: nextApplying, restarting: true, updateFrom: nextFrom }
  }
  if (state === "updating") {
    return { banner: "updating", applying: nextApplying, restarting: nextRestarting, updateFrom: nextFrom }
  }
  if (state === "error" && status.failed === "update") {
    return { banner: "failed", applying: false, restarting: false, updateFrom: nextFrom }
  }
  // The server went away, or came back on the same commit: still restarting.
  if (nextRestarting) {
    return { banner: "restarting", applying: nextApplying, restarting: true, updateFrom: nextFrom }
  }
  if (nextApplying) {
    // A server that stops answering mid-update is restarting under the page.
    if (!status) {
      return { banner: "restarting", applying: nextApplying, restarting: true, updateFrom: nextFrom }
    }
    if (state !== "current" && state !== "error") {
      return { banner: "updating", applying: nextApplying, restarting: nextRestarting, updateFrom: nextFrom }
    }
    nextApplying = false
  }
  const banner = state === "available" || state === "blocked" ? "offered" : "hidden"
  return { banner, applying: nextApplying, restarting: nextRestarting, updateFrom: nextFrom }
}

/** The banner for this answer (null when the server did not answer), or "reload". */
function bannerOf(status) {
  const next = nextUpdateBanner({ applying, restarting, updateFrom }, status)
  applying = next.applying
  restarting = next.restarting
  updateFrom = next.updateFrom
  return next.banner
}

function showUpdate(banner, status) {
  update.root.hidden = banner === "hidden"
  if (update.root.hidden) return
  const working = banner === "updating" || banner === "restarting"
  const state = status && status.state
  update.pulse.hidden = !working
  update.actions.hidden = working || state === "blocked"
  update.apply.disabled = applying
  show(update.error, banner === "failed" ? status.error : "")
  update.changes.replaceChildren()
  if (working) {
    update.title.textContent = banner === "updating" ? "Updating Dezzi" : "Restarting Dezzi"
    show(update.note, banner === "updating" ? ((status && status.step) || "Updating") + "…" : "This page reloads when Dezzi is back.")
    return
  }
  update.title.textContent = "Update available"
  const changes = Array.isArray(status.changes) ? status.changes : []
  for (const change of changes.slice(0, CHANGES_LISTED)) {
    const item = document.createElement("li")
    item.textContent = change.subject
    update.changes.append(item)
  }
  const more = (status.behind || changes.length) - Math.min(changes.length, CHANGES_LISTED)
  if (more > 0) {
    const item = document.createElement("li")
    item.className = "update-more"
    item.textContent = "and " + plural(more, "more change", "more changes")
    update.changes.append(item)
  }
  update.apply.textContent = banner === "failed" ? "Try again" : "Update and restart"
  const open = Number(status.openEditors) || 0
  show(
    update.note,
    state === "blocked"
      ? status.reason
      : open
        ? "Restarts Dezzi and " + plural(open, "open editor", "open editors") + ". Send their changes first."
        : "Restarts Dezzi. It takes about a minute."
  )
}

async function pollUpdate() {
  clearTimeout(updateTimer)
  const poll = ++updatePoll
  const status = await readUpdate()
  if (poll !== updatePoll) return
  const banner = bannerOf(status)
  if (banner === "reload") {
    location.reload()
    return
  }
  showUpdate(banner, status)
  const pending = status && (status.state === "idle" || status.state === "checking")
  const period = banner === "updating" || banner === "restarting" ? 1000 : pending ? 5000 : 10 * 60 * 1000
  updateTimer = setTimeout(pollUpdate, period)
}

update.apply.addEventListener("click", async () => {
  applying = true
  update.apply.disabled = true
  const response = await fetch("/api/update/apply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  }).catch(() => null)
  const status = response ? await response.json().catch(() => null) : null
  if (!response || !response.ok || !status) {
    applying = false
    update.apply.disabled = false
    show(update.error, (status && status.error) || "Could not start the update. Try again.")
    return
  }
  showUpdate(bannerOf(status), status)
  pollUpdate()
})

/*
 * 100% SMOOTH CORNERS FALLBACK (Electron 35 / Chromium 134): browsers that
 * natively support CSS \`corner-shape: superellipse(2)\` do nothing here; older
 * engines get exact analytical superellipse(2) clip-paths on rounded surfaces.
 */
function initSmoothCorners() {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports("corner-shape", "round")) return
  if (typeof ResizeObserver !== "function") return
  document.documentElement.classList.add("de-smooth-fallback")
  const SELECTOR = ".card, .app, .primary, .ghost, .danger-btn, .menu, .menu-item, .toast, .app-more, .row-restore, .row-action, .harness-status, .sheet-panel, #url, .path, select, .cmd-input, .archived-item, .agent-item"
  const STEPS = 8
  const squirclePath = (w, h, r) => {
    const rad = Math.min(r, w / 2, h / 2)
    if (rad <= 0.5 || w <= 0 || h <= 0) return ""
    const pts = []
    const addCorner = (cx, cy, sx, sy, reverse) => {
      for (let i = 0; i <= STEPS; i += 1) {
        const k = reverse ? STEPS - i : i
        const t = (k / STEPS) * (Math.PI / 2)
        const dx = rad * Math.sqrt(Math.cos(t))
        const dy = rad * Math.sqrt(Math.sin(t))
        pts.push((cx + sx * dx).toFixed(2) + " " + (cy + sy * dy).toFixed(2))
      }
    }
    addCorner(w - rad, rad, 1, -1, true)
    addCorner(w - rad, h - rad, 1, 1, false)
    addCorner(rad, h - rad, -1, 1, true)
    addCorner(rad, rad, -1, -1, false)
    return "path('M " + pts.join(" L ") + " Z')"
  }
  const radii = new WeakMap()
  const paint = (node) => {
    if (!node || !node.isConnected) return
    let r = radii.get(node)
    if (r === undefined) {
      r = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0
      radii.set(node, r)
    }
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0 || r <= 0) return
    const p = squirclePath(rect.width, rect.height, r)
    if (p) {
      node.style.clipPath = p
      node.dataset.smoothReady = "1"
    }
  }
  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) paint(entry.target)
  })
  const observed = new WeakSet()
  const watch = (rootNode) => {
    if (!rootNode || rootNode.nodeType !== 1) return
    const list = rootNode.matches(SELECTOR) ? [rootNode, ...rootNode.querySelectorAll(SELECTOR)] : [...rootNode.querySelectorAll(SELECTOR)]
    for (const node of list) {
      if (observed.has(node)) continue
      observed.add(node)
      ro.observe(node)
      paint(node)
    }
  }
  watch(document.body)
  if (typeof MutationObserver === "function") {
    new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of rec.addedNodes) watch(node)
      }
    }).observe(document.body, { childList: true, subtree: true })
  }
}

initSmoothCorners()
pollUpdate()
boot()
refreshAgents()
`

/**
 * A live avatar with an id the script finds it by; \`extra\` adds attributes to its root.
 *
 * The waiting face starts on the card's text edge above its heading, so it is
 * drawn in its bounding box (\`"box"\`) and its coat starts where the text does.
 * The optical middle is for a box that centers the avatar; here it would indent
 * the animal 4px from the edge it is aligned to.
 */
const EDGE_VIEW = avatar.avatarView("point", "box")
function liveAvatar(id, size, emotion, extra = "") {
  return avatar.avatarSvg({ form: "point", size, emotion, id, view: EDGE_VIEW }).replace("<svg ", `<svg id="${id}" ${extra}`)
}

/*
 * The page in the person's accent from its first paint: the attribute and the
 * avatar's tones are on \`<html>\` before the stylesheet applies, so nothing
 * flashes indigo. \`accent\` is the stored id; an unknown one is the default.
 */
export function startScreenPage({ accent } = {}) {
  const chosen = pageAccent(accent)
  return `<!doctype html>
<html lang="en"${chosen === DEFAULT_ACCENT ? "" : ` data-de-accent="${chosen}"`} style="${avatarToneDeclarations(accentHex(chosen))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Open an app · dezzi</title>
<link rel="icon" type="image/svg+xml" href="${FAVICON}">
<style>${startScreenStyle()}</style>
</head>
<body>
  <div class="card-frame">
  <main class="card">
  <!--
    EACH FACE LEADS WITH ITS OWN QUESTION, NOT WITH THE PRODUCT'S NAME.
  -->
  <div class="modal-head" id="choose-head">
    <h1 class="title" id="choose-title">Choose an app to edit</h1>
    <button type="button" class="harness-status" id="harness-status" data-state="off" hidden>
      <span class="harness-dot" aria-hidden="true"></span><span id="harness-status-text"></span>
    </button>
  </div>

  <!--
    What is running, for a tab that arrived here rather than one that pressed
    Start. This used to be a redirect, which is why there was no way back to the
    chooser at all: the URL bounced to the editor and the session was over.

    One question, then one entry per running editor: several apps can be open
    at once, one editor each, so each entry carries its own Continue and Stop.
    "Open another app" adds to the list and stops nothing.
  -->
  <div class="section" id="current" hidden>
    <h1 class="title" id="current-name" tabindex="-1"></h1>
    <ul class="editors" id="editors" aria-labelledby="current-name"></ul>
    <div class="actions">
      <button type="button" class="ghost" id="current-change">Open another app</button>
    </div>
  </div>

  <!--
    An editor that died is an error, not a tip. It used to be \`class="note"\` —
    muted grey, the same weight as a hint — so a crash read like advice.
  -->
  <p class="error" id="stopped" role="alert" hidden></p>

  <!-- Inline confirmation for Archive branch when a local AI harness or archive command is active. -->
  <section class="sheet-panel" id="archive-confirm" role="region" aria-labelledby="archive-confirm-title" hidden>
    <h2 class="sheet-title" id="archive-confirm-title"></h2>
    <p class="sheet-sub" id="archive-confirm-desc"></p>
    <div class="sheet-actions">
      <button type="button" class="ghost" id="archive-confirm-cancel">Cancel</button>
      <button type="button" class="ghost" id="archive-confirm-dezzi">Hide in Dezzi only</button>
      <button type="button" class="danger-btn" id="archive-confirm-run">Archive branch</button>
    </div>
  </section>

  <!-- Inline per-app Harness commands sheet (Start server, Archive branch, Rename app). -->
  <section class="sheet-panel" id="commands-panel" role="region" aria-labelledby="commands-panel-title" hidden>
    <div class="sheet-head">
      <h2 class="sheet-title" id="commands-panel-title"></h2>
      <button type="button" class="text-button" id="commands-close" aria-label="Close harness commands">Close</button>
    </div>
    <div class="sheet-harness">
      <span class="sheet-harness-state" id="commands-harness-state" data-state="off">
        <span class="harness-dot" aria-hidden="true"></span><span id="commands-harness-text"></span>
      </span>
      <button type="button" class="ghost" id="commands-detect">Detect</button>
    </div>
    <div class="cmd-fields">
      <div class="cmd-field">
        <label class="label" for="cmd-start">Start server</label>
        <input id="cmd-start" class="cmd-input" type="text" spellcheck="false">
      </div>
      <div class="cmd-field">
        <label class="label" for="cmd-archive">Archive branch</label>
        <input id="cmd-archive" class="cmd-input" type="text" spellcheck="false">
      </div>
      <div class="cmd-field">
        <label class="label" for="cmd-rename">Rename app</label>
        <input id="cmd-rename" class="cmd-input" type="text" spellcheck="false">
      </div>
    </div>
    <p class="note" id="commands-status" role="status" hidden></p>
    <p class="error" id="commands-error" role="alert" hidden></p>
    <div class="sheet-actions">
      <button type="button" class="ghost" id="commands-cancel">Cancel</button>
      <button type="button" class="primary" id="commands-save">Save commands</button>
    </div>
  </section>

  <!--
    THE WHOLE SCREEN IS ONE QUESTION — which app do you want to edit — AND IT
    HAS EXACTLY TWO ANSWERS: pick one that is running, or describe one that is
    not. Everything below is that shape, and it used to be six sentences.

    The two answers are two groups with a rule between them carrying the word
    "or". A rule is the LAST tool the layout guidance reaches for, and it is the
    right one here for the reason that guidance gives: space can say "these are
    different things", but only a word can say "these are alternatives, do one".
    Read without it, the list over the fields is a sequence — pick an app, THEN
    fill these in — which is the wrong model and the one the deleted prose spent
    twenty words correcting.

    Both the rule and the list's heading come and go with the list itself (see
    \`.has-apps\`). With no dev server up there is no alternative to be the
    second of, so the card is a wordmark, one grey line saying nothing is
    running, two labelled boxes, and the button.
  -->
  <form id="form" autocomplete="off">
    <!--
      THE LIST GOES FIRST, and it did not use to.
      A row click writes both fields below it. A control belongs above what it
      fills; below them it is a shortcut nobody finds until they have already
      done the work by hand.
    -->
    <div class="lists">
      <div class="section">
        <h2 class="label" id="apps-label">Running apps</h2>
        <div class="apps" id="apps" role="radiogroup" aria-labelledby="apps-label"></div>
        <p class="note" id="apps-note" role="status">Looking for dev servers…</p>
        <p class="error" id="apps-error" role="alert" hidden></p>
      </div>
      <!--
        Apps edited before that are not running now (runtime/prototypes.mjs).
        A row is chosen as a running one is, and Start editing then starts its
        dev server. The first few show; Show all shows the rest.
      -->
      <div class="section" id="recent-section" hidden>
        <h2 class="label" id="recent-label">Recent<span class="label-qualifier"> <span aria-hidden="true">·</span> Not running now</span></h2>
        <div class="apps" id="recent" role="radiogroup" aria-labelledby="recent-label"></div>
        <button type="button" class="text-button" id="recent-all" hidden>Show all</button>
      </div>
      <!--
        What was put away, last and closed: a drawer, never the task. Its
        count is on the control, so a closed drawer still says what is in it.
      -->
      <div class="section" id="archived-section" hidden>
        <button type="button" class="disclosure" id="archived-toggle" aria-expanded="false" aria-controls="archived">
          <span class="disclosure-caret" aria-hidden="true"></span>Archived apps<span class="disclosure-count" id="archived-count"></span>
        </button>
        <ul class="archived" id="archived" aria-label="Archived apps" hidden></ul>
      </div>
    </div>

    <!--
      The other answer: the two things the editor needs about any app, as two
      rows of one grid rather than two stacked stanzas of label, box and
      paragraph. One label column, one field column, one shared edge each — the
      pair reads as a single short form at a glance, which is what it is.

      The help under each field is gone with the stanzas. "The address you would
      open in the browser" restated the label beside a placeholder already
      showing \`http://localhost:3000\`. What survives is the one thing a reader
      cannot derive from either: how macOS coughs up an absolute path at all.
    -->
    <div class="fields">
      <p class="or">or</p>

      <div class="field">
        <label class="label" for="url">App address</label>
        <input id="url" name="url" type="text" spellcheck="false" autofocus
               placeholder="http://localhost:3000">
      </div>

      <div class="field">
        <label class="label" for="folder-path">Code folder</label>
        <input id="folder-path" class="path" type="text" spellcheck="false"
               aria-describedby="folder-help folder-error"
               placeholder="/Users/you/Projects/your-app">
        <p class="note" id="folder-help">In Finder: right-click, hold Option, “Copy as Pathname”.</p>
        <p class="error" id="folder-error" hidden></p>
      </div>

      <div class="field" id="script-row" hidden>
        <label class="label" for="script">Start command</label>
        <select id="script"></select>
      </div>
    </div>

    <div class="section">
      <!--
        NEVER DISABLED for a missing answer. A disabled primary button is a grey
        rectangle that answers no question: it cannot be focused, cannot be
        hovered, and carries no explanation of what would enable it. Pressing
        this one is now how you learn what is missing — it focuses the gap and
        says so. \`disabled\` is left for \`busy\` alone, which is a real
        "not yet" and lasts a second rather than the whole visit.
      -->
      <button type="submit" class="primary" id="submit">Start editing</button>
      <p class="note" id="hint" role="status"></p>
      <p class="error" id="submit-error" role="alert" hidden></p>
    </div>
  </form>

  <!--
    The local CLI agents Dezzi may start for Send to agent; see
    \`refreshAgents\`. Not an app, so outside the form's lists, and closed on
    arrival as Archived apps is. Hidden until the server answers with agents.
  -->
  <div class="section" id="agents-section" hidden>
    <button type="button" class="disclosure" id="agents-toggle" aria-expanded="false" aria-controls="agents-body">
      <span class="disclosure-caret" aria-hidden="true"></span>Agents <span class="disclosure-count" id="agents-count"></span>
    </button>
    <p class="sr-only" id="agents-status" role="status"></p>
    <div class="agents-body" id="agents-body" hidden>
      <ul class="agents" id="agents" aria-label="Agents"></ul>
      <p class="error" id="agents-error" role="alert" hidden></p>
      <div class="agents-notes" id="agents-notes" hidden></div>
      <p class="note" id="agents-help">Dezzi starts a connected agent when you send from the Actions tab. Choose Same chat or New chat there.</p>
    </div>
  </div>

  <div class="waiting" id="waiting" hidden>
    <!--
      A heading, and focusable, because the form that held focus is hidden the
      moment this appears — which used to drop the caret on \`<body>\` and leave
      the page with zero tab stops and no way out but a browser reload.

      NO \`role="status"\` on this element, though it carried one briefly. An
      explicit role replaces the implicit one, so it made the waiting view a
      live region and left it with no heading at all — the very thing the line
      above claims it is. It bought nothing either: this lives inside
      \`#waiting\`, which is \`hidden\` until the state arrives, and a live region
      revealed with its text already in it does not reliably announce. What
      actually reads the sentence is the \`focus()\` in \`waitForEditor\`, which is
      also what rescues the keyboard.
    -->
    <!-- The avatar waits with the person: thinking, or worried once contact is lost (\`setFace\`). -->
    <div class="waiting-avatar">${liveAvatar("waiting-avatar", 40, "think")}</div>
    <h2 class="progress" id="progress" tabindex="-1"><span id="progress-text"></span></h2>
    <p class="note" id="waiting-note">A first compile can take a minute. Progress shows in your terminal.</p>
    <!--
      Back stops the waiting and Stop stops the editor. They were one "Cancel"
      that only ever did the first, which read as the second.
    -->
    <div class="actions">
      <button type="button" class="ghost" id="waiting-back">Back</button>
      <button type="button" class="ghost" id="waiting-stop" hidden>Stop</button>
    </div>
  </div>

  <!--
    A newer Dezzi on GitHub (runtime/updater.mjs). Last in the card and
    under a rule: it is never the task this screen is for, and it stays put
    across every face so it cannot be missed either. Hidden while there is
    nothing to say, which includes a check that failed: being offline is not
    news. The button is a ghost, because "Start editing" is the card's one
    loud control.
  -->
  <section class="update" id="update" aria-labelledby="update-title" hidden>
    <h2 class="update-title" id="update-title">
      <span class="pulse" id="update-pulse" aria-hidden="true" hidden></span><span id="update-title-text"></span>
    </h2>
    <ul class="update-changes" id="update-changes"></ul>
    <p class="note" id="update-note" role="status"></p>
    <p class="error" id="update-error" role="alert" hidden></p>
    <div class="actions" id="update-actions" hidden>
      <button type="button" class="ghost" id="update-apply">Update and restart</button>
    </div>
  </section>

  <!-- The rows' More menu, one for every row; see \`openMenu\`. -->
  <div class="menu" id="row-menu" role="menu" hidden></div>
</main>
</div>
<!-- What an action did, and its Undo; see \`showToast\`. -->
<div class="toast-region" id="toast" role="status" aria-live="polite"></div>
<script type="module">${CLIENT}</script>
</body>
</html>
`
}
