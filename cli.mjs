#!/usr/bin/env node

/**
 * `dezzi [appPort] [options]` — the flags are in `USAGE` below, which is
 * also what `--help` prints and what docs/using.md quotes.
 *
 * Every flag is consumed here. The vendored CLI parses `process.argv` at module
 * scope with commander and aborts on anything it does not declare, so argv is
 * rewritten into exactly its shape before it is imported — that reshape is what
 * makes first-party flags possible at all.
 *
 * With the start screen, this command runs in one of two roles. The SUPERVISOR
 * owns the chooser for the whole session and never boots an editor itself; each
 * app the user picks is a CHILD of it, started by re-running this same file with
 * `--no-start` and a port. The two are the same code because they are the same
 * command; `wantsStartScreen` is the whole fork.
 */

import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

import { appName } from "./runtime/app-name.mjs"
import { findConfigFile } from "./runtime/config-file.mjs"
import { onExit, signalForExitCode } from "./runtime/exit-hooks.mjs"
import { ensureSystemPath } from "./runtime/mac-desk.mjs"

if (process.platform !== "win32") process.env.PATH = ensureSystemPath(process.env.PATH)

/*
 * Sixteen file-system threads instead of libuv's four, unless the person
 * running this chose a number. The editor's server reads whole projects — the
 * page list, a component's usages, the lint tools — and a first read of a few
 * thousand small files is bound by how many opens run at once: measured on
 * 1,500 files, ~32ms on four threads, ~19ms on sixteen. Set before anything
 * here touches the pool, which is created on first use.
 */
process.env.UV_THREADPOOL_SIZE ??= "16"

// config.mjs, the dev-server helpers and the browser opener are loaded where
// they are used rather than here. A bare `dezzi` is the start screen, and
// the start screen answers its first page in the time Node takes to bind a
// port plus a few milliseconds — config.mjs alone was more than that.

export const USAGE = `Usage: dezzi [appPort] [options]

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
`

/** This file, as the supervisor has to name it when it re-runs it as a child. */
const CLI_PATH = fileURLToPath(import.meta.url)

/** How long a child asked to stop gets before SIGKILL. See `runEditors`. */
const STOP_GRACE_MS = 5000
/**
 * How long a ready child asked to stop over IPC gets to exit by itself before
 * SIGTERM. It outlasts the child's own bounded MCP close (1.5 s in
 * `shutdownMcpControl`, of which `closeEndpoint`'s grace is 1 s) plus its exit
 * hooks; a child that ignores the message delays a stop by this and no more.
 */
const STOP_ASK_MS = 2500

export function parseArgs(argv) {
  const options = {
    open: undefined,
    start: undefined,
    dev: false,
    verify: false,
    printConfig: false,
    verbose: false,
    update: false,
    checkUpdate: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = () => {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`${arg} needs a value`)
      index += 1
      return value
    }
    // A port flag takes a port. `Number("abc")` is NaN, which a direct run
    // reported in Node's words from the bind and the supervisor dropped
    // without a word. The start screen also takes 0, "any free port".
    const port = (lowest = 1) => {
      const value = next()
      const number = Number(value)
      if (!/^\d+$/.test(value) || number < lowest || number > 65535) {
        throw new Error(`${arg} needs a port number from ${lowest} to 65535 (got ${value})`)
      }
      return number
    }

    if (arg === "--config") options.configPath = next()
    else if (arg === "--project-root") options.projectRoot = next()
    else if (arg === "--start-screen-port") options.startScreenPort = port(0)
    else if (arg === "--dev") options.dev = true
    // Naming the script is asking for it to be run, so it implies the flag.
    else if (arg === "--dev-script") {
      options.devScript = next()
      options.dev = true
    }
    else if (arg === "--proxy-port") options.proxyPort = port()
    else if (arg === "--ws-port") options.wsPort = port()
    else if (arg === "--host") options.host = next()
    else if (arg === "--no-open") options.open = false
    else if (arg === "--open") options.open = true
    else if (arg === "--no-start") options.start = false
    else if (arg === "--start") options.start = true
    else if (arg === "--verbose") options.verbose = true
    else if (arg === "--verify") options.verify = true
    else if (arg === "--print-config") options.printConfig = true
    else if (arg === "--update") options.update = true
    else if (arg === "--check-update") options.checkUpdate = true
    else if (arg === "--help" || arg === "-h") options.help = true
    else if (/^\d+$/.test(arg)) options.appPort = Number(arg)
    else throw new Error(`Unknown option: ${arg}`)
  }

  if (options.proxyPort !== undefined && options.wsPort !== undefined && options.proxyPort === options.wsPort) {
    throw new Error(`--proxy-port and --ws-port must be different (both are ${options.proxyPort})`)
  }

  return options
}

/**
 * An explicitly configured port that is already taken must stop the launch. The
 * vendor's own probe would silently walk to the next free port instead, and a
 * second editor answering on a port the host wrote down is worse than no start.
 */
async function assertPortFree(port, label) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label} port ${port} is not a valid port number (1-65535)`)
  }
  const { isPortFree } = await import("./runtime/editor-ports.mjs")
  if (!(await isPortFree(port))) {
    throw new Error(`${label} port ${port} is already in use`)
  }
}

/**
 * The start screen is the default way in, and the flags are how to say
 * otherwise. It is skipped the moment the command already knows which app it is
 * for — a port on the line, a port in the config, or `--dev` — because at that
 * point a screen asking which app would be asking a question already answered.
 */
function wantsStartScreen(options, config) {
  if (options.start !== undefined) return options.start
  return !options.dev && options.appPort === undefined && config.app.port === null
}

/*
 * The hub token a start screen hands its editor, taken out of the environment
 * before anything else runs. `loadConfig` imports the project's own
 * `dezzi.config.mjs` and Tailwind config into this process, and the lint
 * and library children inherit `process.env`: left there, the token would be
 * readable by project code, which could then act on the hub as this editor.
 * From here it travels only as an argument to `launch`.
 */
function takeHubToken() {
  const value = process.env.DEZZI_MCP_TOKEN || null
  delete process.env.DEZZI_MCP_TOKEN
  return value
}

export async function main(argv = process.argv.slice(2)) {
  const hubToken = takeHubToken()
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(USAGE)
    return
  }
  if (options.update || options.checkUpdate) return updateFromTerminal(options)

  /*
   * The start screen without a config, when there is no config to load.
   *
   * The only thing the screen's role takes from a config is `app.port`, the
   * one answer that skips the chooser; resolving the rest — design system,
   * icons, companions, the host's framework — is for an editor this process
   * never boots. With no file at or above the folder, every one of those is a
   * default, and a default `app.port` is null, so the answer is already known.
   * A config that exists is still loaded in full below, so one that names a
   * port, or one that is broken, behaves exactly as it always has.
   */
  if (
    !options.printConfig &&
    !options.verify &&
    wantsStartScreen(options, { app: { port: null } }) &&
    options.configPath === undefined &&
    findConfigFile(options.projectRoot ?? process.cwd()) === null
  ) {
    return supervise(options)
  }

  const overrides = {
    app: { port: options.appPort, host: options.host, open: options.open },
    ports: { proxy: options.proxyPort, ws: options.wsPort },
  }
  const [{ loadConfig }, devServer] = await Promise.all([
    import("./config.mjs"),
    import("./runtime/dev-server.mjs"),
  ])
  const { ensureAppRunning, loopbackHostFor, urlHost } = devServer
  /*
   * `--project-root` rather than a working directory. A child spawned with
   * `cwd: projectRoot` cannot read its own cwd back when that folder is one
   * macOS protects — `chdir` succeeds and every later `process.cwd()` fails
   * with EPERM — so the root travels as an argument the child never has to ask
   * the OS about.
   */
  const config = await loadConfig({
    cwd: options.projectRoot,
    configPath: options.configPath,
    overrides,
  })

  if (options.printConfig) {
    process.stdout.write(`${JSON.stringify(config, null, 2)}\n`)
    return
  }

  if (options.verify) {
    // Loaded here and at the launch below, not up top: importing the launcher
    // is a third of this file's startup, and the start screen — the process a
    // bare `dezzi` runs — never launches an editor itself.
    const [{ readOverlaySource, resolveVendor }, { patchOverlay }] = await Promise.all([
      import("./runtime/launcher.mjs"),
      import("./runtime/vendor-patch.mjs"),
    ])
    const source = readOverlaySource(config)
    const patched = patchOverlay(source, config)
    console.log("PASS React Rewrite overlay patch compatibility")
    // A hoisted or symlinked install resolves outside the project, where a
    // relative path reads as a stack of `../` and hides which copy was checked.
    const overlay = resolveVendor(config).overlay
    const inProject = overlay.startsWith(`${config.projectRoot}${path.sep}`)
    console.log(`Checked: ${inProject ? path.relative(config.projectRoot, overlay) : overlay}`)
    console.log(`Config: ${config.configPath ?? "defaults (no dezzi.config.mjs found)"}`)
    console.log(`Patched bundle: ${source.length} -> ${patched.length} bytes`)
    return
  }

  /*
   * The start screen answers the three questions this command used to require
   * on the line — which app, which folder, and whether to start it — from a
   * page, before anything else has bound a port. Answering them is a job of its
   * own: nothing below this line runs in the process that serves it.
   */
  if (wantsStartScreen(options, config)) return supervise(options)
  // Loading from here on, beside the port checks and the app probe, rather than
  // at the top of the file, where the start screen paid for it too.
  const launcherReady = import("./runtime/launcher.mjs")

  // With `--dev` the port can no longer be left to the vendor's framework
  // detection: a dev server has to be told one before it can be asked.
  const appPort =
    options.appPort ??
    config.app.port ??
    (options.dev ? config.app.devPort : null)
  const devScript = options.dev ? options.devScript ?? config.app.devScript : null

  // The app probe below starts now, beside the port checks: it is a loopback
  // round trip with nothing to wait for from them.
  if (config.ports.ws !== "auto" && config.ports.proxy !== "auto" && config.ports.ws === config.ports.proxy) {
    throw new Error(`Proxy and WebSocket ports must be different (both are ${config.ports.proxy})`)
  }
  const appProbe = devScript === null && appPort !== null ? loopbackHostFor(appPort) : null
  for (const [port, label] of [
    [config.ports.ws, "WebSocket"],
    [config.ports.proxy, "Proxy"],
  ]) {
    if (port !== "auto") await assertPortFree(port, label)
  }

  /*
   * The address the app is actually on, which is not always the one asked for.
   *
   * A server this command starts is told `--host`, so it lands where it was
   * sent. A server the DESIGNER started is wherever their own dev script put
   * it, and `vite` and `ng serve` both default to the name `localhost` — which
   * on an IPv6-first machine is `[::1]` and nothing on `127.0.0.1`. Attaching
   * to the address we wanted rather than the one answering is how a running,
   * working app came back as "nothing is listening".
   *
   * Only ever a loopback address either way: this is a resolution among the
   * two, not a widening.
   */
  let appHost = config.app.host
  // `{ pgid, script, startedAt }` of a dev server this process started, for
  // its registry entry; null when it attached to one already running.
  let startedDevServer = null

  if (devScript !== null) {
    const app = await ensureAppRunning({
      projectRoot: config.projectRoot,
      host: config.app.host,
      port: appPort,
      script: devScript,
      // Angular's `ng serve` ignores PORT and reads `--port`; neither it nor
      // Vite binds 127.0.0.1 unless told. Which flags (if any) a host needs is
      // a property of its framework, resolved once in the config.
      portFlag: config.app.devPortFlag,
      hostFlag: config.app.devHostFlag,
    })
    // A server it started is stopped when this process exits: registered by
    // `ensureAppRunning` the moment it spawned, so Ctrl+C or a Stop during a
    // slow first compile takes it down too.
    // `ensureAppRunning` reports the address it found or reached — a script
    // that ignored the host flag, or that had none, may still have gone to the
    // other one, and an app it attached to rather than started is wherever the
    // designer's own command put it.
    appHost = app.host ?? (await loopbackHostFor(appPort)) ?? config.app.host
    startedDevServer = app.devServer ?? null
  } else if (appPort !== null) {
    const found = await appProbe
    if (!found) {
      // The vendor's own health check fails here too, but it fails from inside
      // a banner that has already claimed to be starting, and it does not know
      // that starting the app is something this command can do.
      throw new Error(
        `Nothing is listening on http://${urlHost(config.app.host)}:${appPort}.\n` +
          `  Start your dev server first, or run with --dev to start it here.`
      )
    }
    if (found !== config.app.host) {
      // Said out loud. It is the difference between the editor proxying the app
      // and proxying nothing, and a silent correction is impossible to debug
      // when some later thing goes wrong for an unrelated reason.
      console.log(
        `[dezzi] your app is on http://${urlHost(found)}:${appPort} — attaching there`
      )
    }
    appHost = found
  }

  const { launch } = await launcherReady
  await launch(config, {
    appPort,
    host: appHost,
    open: config.app.open,
    verbose: options.verbose,
    devServer: startedDevServer,
    hubToken,
    /*
     * How a supervised child tells its parent where the editor is. `process.send`
     * exists only when this process was spawned with an IPC channel, so an
     * ordinary run passes a function that does nothing.
     *
     * IPC rather than the endpoint file: that file is written inside the
     * project folder, and the write fails outright on the folders macOS
     * protects — which is where a great many people keep their projects. The
     * proxy comes up fine there; only the note about it does not.
     */
    onReady: (url) => process.send?.({ type: "ready", url }),
  })
}

/**
 * The supervisor: the chooser is the session, and each chosen app is a process
 * under it.
 *
 * A fresh process per app is not ceremony. The vendored CLI is a one-shot
 * `await import(...)` that reads the project root, the source roots, the routes
 * and the browser prelude at module scope, and it binds 3456/3457 as it goes.
 * There is no in-process way to point it at a second app, so switching apps
 * means a second process — and the only honest way to have a chooser that
 * outlives the choice is for the chooser not to be in that process at all.
 *
 * Many children at once, one per app. See `runEditors`.
 */
async function supervise(options) {
  // Imported here, not at the top: the screen's page and styles are ~1,700
  // lines that every editor launch — the supervisor's children included —
  // would otherwise parse before binding anything, for a screen only this
  // role serves.
  const [{ createStartScreen }, updates] = await Promise.all([
    import("./runtime/start-screen.mjs"),
    import("./runtime/updater.mjs"),
  ])
  // The supervisor is the one process that lives as long as the session, so
  // it owns the update check. DEZZI_NO_UPDATE_CHECK=1 turns it off.
  const updater = process.env.DEZZI_NO_UPDATE_CHECK === "1" ? null : updates.createUpdater({ log: console.log })
  let editors = null
  // `mcp: {}` lets this screen serve MCP between apps when the designer turns
  // that on. It is the only screen that outlives its editors.
  const screen = await createStartScreen({
    port: options.startScreenPort,
    mcp: {},
    updater,
    onRestart: (resume) => restartAfterUpdate({ screen, editors, resume, updates }),
  })
  onExit(screen.close)

  const { allocatePorts } = await import("./runtime/editor-ports.mjs")
  editors = runEditors(screen, { options, allocatePorts })
  // Ctrl+C here is Ctrl+C for every editor too. Each child is a process of its
  // own, so nothing takes them down on the way out unless this line does.
  onExit(editors.killAll)

  console.log(`[dezzi] open ${screen.url} to choose an app`)
  // The editors the restart that started this process stopped, back on the
  // ports they had (runtime/editor-ports.mjs remembers each app's pair).
  screen.resume(updates.takeResume())
  updater?.start()
  if (options.open !== false) {
    const { openBrowser } = await import("./runtime/open-browser.mjs")
    openBrowser(screen.url)
  }

  await editors.done
}

/**
 * Runs the update the start screen just put on disk.
 *
 * The open editors are written down first, so the new supervisor starts them
 * again. Then, when the Mac app's desk runs from this copy, launchd restarts
 * it, and the desk starts its start screen again. A start screen the desk
 * started is stopped by that restart; any other one restarts itself: it
 * closes everything and runs the new cli.mjs in its place, on the same
 * terminal, staying as the parent so the terminal and Ctrl+C keep working.
 */
async function restartAfterUpdate({ screen, editors, resume, updates }) {
  updates.saveResume(resume)
  const desk = updates.deskRunsFrom()
  if (desk) updates.restartDesk()
  if (desk && process.env.DEZZI_DESK_CHILD === "1") return
  screen.close()
  await editors?.stopAll()
  const argv = process.argv.slice(2).filter((arg) => arg !== "--open" && arg !== "--no-open")
  const child = spawn(process.execPath, [CLI_PATH, ...argv, "--no-open"], { stdio: "inherit", env: process.env })
  onExit(() => child.kill("SIGTERM"))
  child.once("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)))
}

/** `dezzi --check-update` and `dezzi --update`, for a terminal. */
async function updateFromTerminal(options) {
  const updates = await import("./runtime/updater.mjs")
  const updater = updates.createUpdater({
    log: options.update ? console.log : () => {},
    ...(options.update ? {} : { markerFile: null }),
  })
  const status = await updater.check()
  const say = (line) => console.log(`[dezzi] ${line}`)
  if (status.state === "current") return say(`up to date (${status.current?.short ?? status.version})`)
  if (status.state !== "available") {
    process.exitCode = 1
    return say(status.error ?? status.reason ?? `cannot update (${status.state})`)
  }
  say(`${status.behind ?? "new"} change${status.behind === 1 ? "" : "s"} on main since ${status.current?.short ?? "this copy"}:`)
  for (const change of status.changes) console.log(`  ${change.commit}  ${change.subject}`)
  if (!options.update) return say("run `npx dezzi --update` to update")
  const done = await updater.apply()
  if (done.state !== "updated") {
    process.exitCode = 1
    return say(done.error)
  }
  if (updates.deskRunsFrom()) {
    updates.restartDesk()
    say(`updated to ${done.updatedTo}; the Mac app restarted with it`)
  } else {
    say(`updated to ${done.updatedTo}; restart dezzi to use it`)
  }
}

/**
 * The supervisor's loops over a start screen, apart from the process plumbing
 * so a test can drive them with fake children (`spawnEditor`) and fake ports
 * (`allocatePorts`).
 *
 * It used to run one editor and kill it on every choice. In the Mac app, a tab
 * per editor, that meant opening a second app in a new tab killed the first
 * app's editor under the tab still showing it. Now each choice is a child of
 * its own, on its own proxy and socket ports, and a child ends only when:
 * Stop asks for it (`screen.nextStop()`), it exits by itself, a choice
 * replaces it (`choice.replaces`: same app port, another folder), or the
 * supervisor exits (`killAll`) or restarts (`stopAll`).
 *
 * One record per editor id, keyed by the screen's id, moved only by
 * `transition`:
 *
 *   (none)     --choice arrives-->                     allocating
 *   (none)     --stop arrives before its choice-->     exited   (reported; the choice is dropped when it comes)
 *   allocating --stop, stopAll or killAll-->           exited   (never spawned; reported to the screen)
 *   allocating --ports found, still wanted-->          running  (the --proxy-port pair is spent here)
 *   running    --stop, replaced, stopAll-->            stopping (ready: IPC {type:"stop"}, SIGTERM after
 *                                                                the ask, SIGKILL after the grace; not
 *                                                                ready: SIGTERM, SIGKILL after the grace)
 *   running    --killAll-->                            stopping (SIGTERM: the supervisor is exiting now)
 *   running    --exits, or fails to spawn-->           exited   (the reason goes to the screen)
 *   stopping   --exits-->                              exited   (silently: the screen holds the reason)
 *
 * An exited record stays, so a late stop for it is a no-op rather than a
 * cancellation waiting for a choice that will never come. Ids are never
 * reused, and a record is a few fields.
 *
 * Choices are handled one at a time, so two arriving together cannot be given
 * the same ports before either child has bound them. A choice waits for every
 * editor still `stopping` on its app port (Stop, then Start again before the
 * old process exited, from this folder or another), so the app gets its
 * remembered ports back instead of a second pair while the first is still
 * held, and two editors never proxy one app port.
 */
export function runEditors(
  screen,
  {
    options = {},
    spawnEditor = spawnChild,
    allocatePorts,
    log = console.log,
    stopGraceMs = STOP_GRACE_MS,
    stopAskMs = STOP_ASK_MS,
  } = {}
) {
  const editors = new Map()
  // The flag pair beats the first editor's remembered pair, and only the
  // first's: spent when an editor first reaches `running`. See `allocatePorts`.
  let flagsSpent = false
  // Set by stopAll and killAll: the supervisor is going away, so a choice
  // still finding its ports must not spawn a child after everything stopped.
  let closing = false

  function transition(record, next, fields = {}) {
    if (!EDITOR_TRANSITIONS[record.state].includes(next)) return false
    Object.assign(record, fields, { state: next })
    return true
  }

  /*
   * An editor that ends without ever having a process. The screen still holds
   * it as `stopping` (a Stop) or `starting`, and only `reportStopped` moves it
   * to `gone`: without the report it stayed `stopping` for the rest of the
   * session, and the next choice for its app port named it in `replaces`
   * instead of the editor that was really still running there.
   */
  function drop(record) {
    if (transition(record, "exited")) screen.reportStopped("", record.id)
  }

  /*
   * An exit asked for is not news: the screen already holds the reason, or
   * the replacement already took the editor's place.
   *
   * Every later start of the same app waits on this, so a child that ignores
   * the ask and SIGTERM (a stuck dev server, a busy event loop) would hold
   * that app behind it. It gets `stopAskMs` to leave by itself, then a few
   * seconds after SIGTERM to close its servers, then SIGKILL.
   */
  function stop(record) {
    if (record.state === "allocating") drop(record)
    if (transition(record, "stopping")) {
      const { child } = record
      const timers = new Set()
      const later = (ms, fn) => timers.add(setTimeout(fn, ms))
      let signalled = false
      const terminate = () => {
        if (signalled) return
        signalled = true
        child.kill("SIGTERM")
        later(stopGraceMs, () => child.kill("SIGKILL"))
      }
      if (askToStop(record, terminate)) later(stopAskMs, terminate)
      else terminate()
      record.gone.then(() => timers.forEach(clearTimeout))
    }
    return record.gone ?? Promise.resolve()
  }

  /*
   * Asks a ready child to stop over IPC, so it closes its MCP endpoint before
   * it exits: a parked `wait_for_change` then gets `endpoint_closing` instead
   * of a cut socket. A signal cannot do this, because the vendor's own SIGTERM
   * handler calls `process.exit` synchronously and no async close outlives it.
   *
   * Only once the child said "ready": the launcher listens for the message
   * from `launch()` on, and nothing serves MCP before the proxy binds, so a
   * child still starting has nothing to close and is signalled at once.
   * Returns false when nothing was sent. `failed` runs if the send itself
   * fails later, so a closed channel costs no wait.
   */
  function askToStop(record, failed) {
    const { child } = record
    if (!record.ready || !child.connected || typeof child.send !== "function") return false
    try {
      child.send({ type: "stop" }, (error) => {
        if (error) failed()
      })
      return true
    } catch {
      return false
    }
  }

  /** Ports held or about to be bound by this supervisor's editors. */
  function takenPorts() {
    return [...editors.values()]
      .filter((record) => record.ports && (record.state === "running" || record.state === "stopping"))
      .flatMap((record) => [record.ports.proxyPort, record.ports.wsPort])
  }

  async function start(choice) {
    // A record already there was stopped or replaced while still queued.
    if (editors.has(choice.id)) return
    if (closing) {
      screen.reportStopped("", choice.id)
      return
    }
    const record = { id: choice.id, state: "allocating", appPort: choice.appPort, ready: false }
    editors.set(choice.id, record)

    const displaced = choice.replaces ? editors.get(choice.replaces) : null
    // Waiting frees the app's old ports and its source writes before the
    // replacement comes up.
    if (displaced) await stop(displaced)
    // Every editor still stopping on this app port, whatever its folder: the
    // screen names only one in `replaces`, and two editors must never proxy
    // one app port at once.
    for (const other of [...editors.values()]) {
      if (other !== record && other.state === "stopping" && other.appPort === record.appPort) await other.gone
    }
    if (record.state !== "allocating" || closing) return void drop(record)

    const derivedWs = options.proxyPort && options.proxyPort < 65535 ? options.proxyPort + 1 : null
    const preferred = options.proxyPort
      ? { proxyPort: options.proxyPort, wsPort: options.wsPort ?? derivedWs }
      : null
    const explicit = preferred !== null && !flagsSpent
    const ports = await allocatePorts({ projectRoot: choice.projectRoot, appPort: choice.appPort, taken: takenPorts(), preferred, explicit })
    // Stopped from the screen, or the supervisor closing, before it ever had
    // a process.
    if (record.state !== "allocating" || closing) return void drop(record)

    const { child, exited } = startEditor(options, choice, screen, { ports, spawnEditor, log })
    transition(record, "running", { child, ports })
    flagsSpent = true
    // From here the child listens for the stop message. See `askToStop`.
    child.on("message", (message) => {
      if (message?.type === "ready") record.ready = true
    })
    record.gone = exited.then((reason) => {
      const asked = record.state === "stopping"
      transition(record, "exited", { child: null })
      // The screen hears every exit, so its own record moves from `stopping`
      // to `gone` rather than ageing out; after a Stop it keeps the reason it
      // was stopped with. A child that dies on its own — a crash, a port
      // clash, a project the vendor refuses — must not take the supervisor
      // with it. The chooser is still up, so it is where the explanation goes
      // and where the next attempt starts.
      screen.reportStopped(reason, choice.id)
      if (!asked) log(`[dezzi] ${reason}`)
    })
  }

  async function choiceLoop() {
    for (;;) {
      let choice
      try {
        choice = await screen.nextChoice()
      } catch {
        // `close()` rejects the ask nobody answered — the process is exiting.
        return
      }
      try {
        await start(choice)
      } catch (error) {
        const record = editors.get(choice.id)
        if (record) transition(record, "exited")
        screen.reportStopped(
          `The editor for ${appName(choice)} could not start (${error.message}). Pick an app below to try again.`,
          choice.id
        )
      }
    }
  }

  async function stopLoop() {
    for (;;) {
      let request
      try {
        request = await screen.nextStop()
      } catch {
        return
      }
      const record = editors.get(request.id)
      if (record) void stop(record)
      else {
        // Still in the screen's queue: its choice finds this and is dropped.
        editors.set(request.id, { id: request.id, state: "exited", appPort: null, ready: false })
        screen.reportStopped("", request.id)
      }
    }
  }

  return {
    done: Promise.all([choiceLoop(), stopLoop()]).then(() => {}),
    /** The state of one editor id, or null for an id this supervisor has not seen. */
    stateOf(id) {
      return editors.get(id)?.state ?? null
    },
    /** Stops every editor and waits for each to exit; nothing starts after. */
    stopAll() {
      closing = true
      return Promise.all([...editors.values()].map(stop)).then(() => {})
    },
    /** Synchronous, because it runs from the process's `exit` handler. */
    killAll() {
      closing = true
      for (const record of editors.values()) {
        if (record.state === "allocating") drop(record)
        if (transition(record, "stopping")) record.child.kill("SIGTERM")
      }
    },
  }
}

/** Which state an editor record may move to from each state. See `runEditors`. */
export const EDITOR_TRANSITIONS = Object.freeze({
  allocating: Object.freeze(["running", "exited"]),
  running: Object.freeze(["stopping", "exited"]),
  stopping: Object.freeze(["exited"]),
  exited: Object.freeze([]),
})

/** The argv that turns this command into the single-app child of a supervisor. */
export function childArgv(options, choice, ports = {}) {
  return [
    CLI_PATH,
    "--project-root",
    choice.projectRoot,
    // The chooser is the parent's, and there is only one of it.
    "--no-start",
    // The tab that pressed Start moves itself to the editor. A window opened
    // from here would be the same page a second time, one of them orphaned.
    "--no-open",
    String(choice.appPort),
    ...(choice.devScript ? ["--dev-script", choice.devScript] : []),
    // Every child is told its pair. Left to the vendor, each would take
    // 3456/3457 or wander to whatever was next, and an app's notes live under
    // its proxy's origin. A supervisor's own flags are only the first pair.
    ...(ports.proxyPort ?? options.proxyPort ? ["--proxy-port", String(ports.proxyPort ?? options.proxyPort)] : []),
    ...(ports.wsPort ?? options.wsPort ? ["--ws-port", String(ports.wsPort ?? options.wsPort)] : []),
    ...(options.host ? ["--host", options.host] : []),
    ...(options.configPath ? ["--config", options.configPath] : []),
    ...(options.verbose ? ["--verbose"] : []),
  ]
}

/**
 * The sentence the chooser shows where the editor used to be.
 *
 * All three end by naming the next action, and the crash case used not to. It
 * said where the output was and stopped there — which is the one of the three
 * where the reader most needs telling that the screen in front of them still
 * works, because the other two are things they did on purpose and this is not.
 */
function farewell(choice, code, exitSignal) {
  const name = appName(choice)
  // A child that ran its exit hooks exits 128 + the signal's number rather
  // than by the signal itself (runtime/exit-hooks.mjs); it was still stopped.
  const signal = exitSignal ?? signalForExitCode(code)
  if (signal) return `The editor for ${name} was stopped (${signal}). Choose an app to start again.`
  if (code === 0) return `The editor for ${name} closed. Choose an app to start again.`
  return (
    `The editor for ${name} stopped with code ${code}. Its output is in the terminal ` +
    "running dezzi. Pick an app below to try again."
  )
}

/** The production `spawnEditor`: this same file, re-run as one app's editor. */
function spawnChild(argv, env) {
  return spawn(process.execPath, argv, {
    // The child's banner and the app's compile output are what the person in
    // the terminal came to read, so they stay on the terminal unedited. The
    // fourth stream is the IPC channel `onReady` answers on.
    stdio: ["inherit", "inherit", "inherit", "ipc"],
    // Deliberately no `cwd`. See `--project-root`.
    env,
  })
}

/**
 * Spawns one app's editor and wires its messages to the screen. Returns the
 * child and a promise of the sentence that describes how it ended; whether
 * that sentence is shown is the caller's decision (an exit it asked for is
 * not news).
 */
function startEditor(options, choice, screen, { ports, spawnEditor = spawnChild, log = console.log } = {}) {
  // Its own token, bound to its folder, never the screen's: a token read out
  // of one editor's environment must not reach another project.
  const token = screen.editorToken?.(choice) ?? null
  const { DEZZI_MCP_TOKEN: _inherited, ...env } = process.env
  const child = spawnEditor(childArgv(options, choice, ports), {
    ...env,
    DEZZI_CHOOSER_URL: screen.url,
    ...(token ? { DEZZI_MCP_TOKEN: token } : {}),
  })

  child.on("message", (message) => {
    if (message?.type !== "ready") return
    screen.reportReady(
      message.url,
      {
        appUrl: choice.appUrl,
        projectRoot: choice.projectRoot,
        packageName: choice.packageName,
        name: appName(choice),
      },
      choice.id
    )
    log(`[dezzi] editing ${appName(choice)} at ${message.url} — ${screen.url} to open another app`)
  })

  const exited = new Promise((resolve) => {
    let settled = false
    const settle = (reason) => {
      if (settled) return
      settled = true
      resolve(reason)
    }
    child.once("exit", (code, signal) => settle(farewell(choice, code, signal)))
    // A spawn that fails outright (EAGAIN, EMFILE, ENOMEM under load) emits
    // `error` and may never emit `exit`; with no listener the event throws and
    // takes the supervisor down.
    child.once("error", (error) => {
      const name = appName(choice)
      settle(`The editor for ${name} could not start (${error.message}). Pick an app below to try again.`)
    })
  })
  return { child, exited }
}

/** npm exposes package bins through a symlink in `node_modules/.bin`. Compare
 * canonical paths so the installed command boots just like `node cli.mjs`. */
function isDirectRun(entry = process.argv[1]) {
  if (!entry) return false
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectRun()) {
  try {
    await main()
  } catch (error) {
    console.error(`\n  dezzi: ${error.message}\n`)
    process.exit(1)
  }
}
