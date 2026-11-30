#!/usr/bin/env node
/**
 * Real-browser check that the loop closes: an edit on the canvas, Send to
 * agent, an agent that takes it and changes the source, a dev server that
 * hot-updates, and the Changes tab saying what became of it.
 *
 *   node tools/loop-e2e.mjs
 *   node tools/loop-e2e.mjs --hub                 # MCP served by a start screen
 *   node tools/loop-e2e.mjs --only adapted
 *   node tools/loop-e2e.mjs --headed --keep       # leave it up to look at
 *   node tools/loop-e2e.mjs --shots               # a picture of each scenario
 *   node tools/loop-e2e.mjs --video               # record `landed` as a video
 *   node tools/loop-e2e.mjs --agent cloudcode     # `run-landed` with the real agent the editor starts
 *                                                 # (costs one model turn; also with --hub)
 *   node tools/loop-e2e.mjs --hub --only restart --away-shim
 *                                                 # answers "unknown" as away, in the browser, for a
 *                                                 # server older than the `away` marker
 *
 * What it proves is the half the jsdom suites cannot: the server's change
 * states (`server/handoff.mjs`, `GET /changes`) and the page's reader of them
 * (`src/annotations/change-state.ts`, `landing.ts`) agree on a real page, over
 * a real hot update, in both placements of the queue.
 *
 * ## What it starts
 *
 *  - a small Vite + React app in a temp folder, its node_modules borrowed by
 *    symlink from DESIGNLAYER_E2E_DEPS (default `~/.cache/dl-e2e-deps/node_modules`);
 *  - a DesignLayer editor on free ports under a HOME of its own, serving MCP on
 *    a free port, or with `--hub`, a start screen in this process serving MCP
 *    and the editor relaying to it;
 *  - a scripted agent: an MCP client in this process that calls
 *    `wait_for_change`, rewrites the app's source (or does not), and calls
 *    `resolve_change`.
 *
 * The app styles itself with a few Tailwind-like utility classes written out
 * by hand in `src/app.css`, and the editor runs with `host.tailwind`. So the
 * brief says "replace `rounded-xl` with `rounded-[20px]`", and the agent's
 * edit is what an agent does in most apps DesignLayer is used on: a class name
 * changed in the JSX, which Vite hot-updates without a reload. A plain CSS rule
 * rewrite would prove less, because React would not re-render the element.
 *
 * ## What it never touches
 *
 * Any running editor, start screen or MCP endpoint (every port is a free one,
 * and every process gets the temp HOME, so no registry, ticket or state file
 * under the real one is read or written). `--agent cloudcode` gives the real
 * agent the endpoint under a server name of its own, not `designlayer`, so it
 * cannot call an editor the user has configured, and it deletes the CloudCode
 * sessions it made in the temp folder afterwards.
 *
 * ## Scenarios
 *
 *   landed             radius edit → Sent → Working → source written → Done before
 *                      resolve_change, preview gone; resolve → one toast quoting it.
 *   adapted            the agent writes another value → Adapted: now …, preview gone.
 *   not-applied        the agent resolves applied and edits nothing → Not applied: still ….
 *   rejected           rejected with a reason → Rejected: reason, preview kept, error toast.
 *   note-items         two typed notes, item 2 rejected → Done, Rejected:, the counts.
 *   forwarded          a new-session send resolved forwarded stays Working; applied → Done.
 *   second-send        after Done, a new edit and send: the done row leaves and the
 *                      brief does not carry it.
 *   remove-after-send  ✕ on a landed row writes nothing back.
 *   undo-after-landing Cmd+Z after a landing puts no stale preview over the code.
 *   remove-working     ✕ on a row still Working takes the preview off, writes nothing.
 *   code-inline        the code sets the same style inline (React's `style` prop) and
 *                      the agent changes it there: the code's value is never taken off.
 *   code-inline-early  the same element, a preview that equals the stylesheet: not
 *                      Done before the agent acts.
 *   delete-in-list     delete the 2nd of 3 list items; the code drops it: Done, though
 *                      the captured selector now matches the 3rd.
 *   quiet              no /changes request with nothing in flight; ~1/s with one;
 *                      none while hidden.
 *   old-server         /changes answers 404: rows say Sent, no error toast, asked once.
 *   outside-options    the scripted agent calls propose_options on the real page: the bar
 *                      shows beside the card (not over it) with no panel, hovering previews,
 *                      a click keeps one, the tool returns the pick, the row is an edit, and
 *                      list_unsent reads it. Then update_change shows on the change.
 *   restart            the queue's process restarts while Working: Sent, the tooltip
 *                      says the result is not known, polling stops. With --hub and a
 *                      server that answers `away: true`, the row keeps its state and
 *                      the page keeps asking instead. Runs last.
 *
 * ## Runs: DesignLayer starts the agent (roadmap phase 2)
 *
 * The `run-*` scenarios set **Send to** to an installed agent and press Send,
 * so the editor's server starts the agent itself (PHASE2-SPEC 3.2). The agent
 * is `test/fixtures/fake-acp-agent.mjs` behind a `cloudcode` shim on PATH (the
 * editor is a child process, so the service's `agents` seam cannot reach it;
 * a shim also goes through the real catalog lookup). The shim's folder leads
 * PATH, so it wins over an installed CloudCode. What the fake agent does in a
 * turn is the scenario's script, written to FAKE_ACP_SCRIPT_FILE before each
 * send (the agent process stays warm between runs and reads it every turn);
 * FAKE_ACP_LOG keeps every prompt, so a scenario can read the brief it got.
 * With --hub the start screen holds the runs, with the same environment.
 *
 *   run-landed         Send to = CloudCode: Working, the card names the agent and an
 *                      activity line, the JSX changes, the row says Done while the
 *                      run still works, the card says Done with the file, one toast.
 *   run-real-titles    the fake agent replays CloudCode's own tool calls (the tool's name
 *                      as the title, then a bare path or ""): the card's second line reads
 *                      "Reading src/App.jsx", "Editing src/App.jsx", "Reporting the result
 *                      to DesignLayer", never a bare name; the log has no empty step.
 *   run-resolve        the agent calls resolve_change on designlayer-run with
 *                      per-item results: Done and Rejected rows.
 *   run-stop           Stop: "Stopping…", then Stopped on the card and the rows with
 *                      one press; the next brief carries them ("Sent before").
 *   run-permission     the agent asks to run a command: the card says Asking with the
 *                      title, a toast while the Design tab is in front, Show brings
 *                      the Changes tab, Allow → Done. A second run: Deny.
 *   run-undo           Undo (two presses): "Put 1 file back", the bytes are back,
 *                      the rows say Undone, the next brief carries them as new.
 *   run-undo-conflict  a file changed after the run: "Undo the rest" and Cancel;
 *                      Cancel leaves everything.
 *   run-queued         two sends: the second row says Sent and the card Queued,
 *                      then both finish.
 *   run-fails          the agent exits mid-turn: Stopped with the message, an
 *                      error toast.
 *   run-reload         the dev server reloads the page while a run works, with one sent
 *                      and one unsent edit: the sent row comes back Working with its
 *                      card, the unsent one with its preview, and the sent row says
 *                      Done once the run lands (roadmap wave 3, K4 and K5).
 *   run-no-agent       no agent and nothing attached: Send is hidden; with one it
 *                      shows and its tooltip names it. Restarts the stack.
 *   run-mac-path       the process that holds runs has PATH=/usr/bin:/bin:/usr/sbin:/sbin;
 *                      the agent is found in ~/.local/bin and the run lands.
 *
 * `--agent cloudcode` runs `run-landed` with the real CloudCode, started by the
 * editor in the temp project (DESIGNLAYER_AGENT_HOME is the real home, for its
 * sign-in). The project gets a `cloudcode.jsonc` that turns off the MCP
 * servers a person's global config may point at a live editor
 * (`design-editor`, `designlayer`), so the only DesignLayer server the agent
 * sees is `designlayer-run` on this tool's own port. It prints a timeline.
 *
 * `panel-chat` (a send from an agent's panel) is not here: the stand-in host
 * lives inside tools/mcp-app-e2e.mjs, whose `send-current` scenario already
 * checks that a chat send carries the change id to resolve.
 *
 * Needs the globally installed Playwright, like tools/mcp-app-e2e.mjs. A
 * failure leaves a screenshot in `.harness/loop-e2e/` (gitignored), `--shots`
 * leaves one of every scenario as it ended, and `--video` a .webm of `landed`.
 */

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { chromium } from "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright/index.mjs"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const SHOTS = path.join(ROOT, ".harness", "loop-e2e")
const SCENARIOS = [
  "landed", "adapted", "not-applied", "rejected", "note-items", "forwarded", "second-send", "remove-after-send",
  "undo-after-landing", "remove-working", "code-inline", "code-inline-early", "delete-in-list", "quiet", "old-server",
  "outside-options",
  "run-landed", "run-real-titles", "run-resolve", "run-stop", "run-permission", "run-undo", "run-undo-conflict", "run-queued", "run-fails", "run-reload",
  "restart", "run-no-agent", "run-mac-path",
]
const FAKE_AGENT = path.join(ROOT, "test", "fixtures", "fake-acp-agent.mjs")
const SHORT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
// The real home, before the hub moves HOME: a real agent's sign-in lives there.
const REAL_HOME = os.homedir()

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const only = option("--only")
const realAgent = option("--agent")
const headed = args.includes("--headed")
const keep = args.includes("--keep")
const hubMode = args.includes("--hub")
const shots = args.includes("--shots")
const video = args.includes("--video")
const awayShim = args.includes("--away-shim")
// Read before HOME moves for the hub: the cache is under the real one.
const DEPS = process.env.DESIGNLAYER_E2E_DEPS || path.join(os.homedir(), ".cache", "dl-e2e-deps", "node_modules")

if (only && !SCENARIOS.includes(only)) {
  console.error(`unknown scenario "${only}"; one of ${SCENARIOS.join(", ")}`)
  process.exit(2)
}
if (realAgent && !["cloudcode", "jetski"].includes(realAgent)) {
  console.error(`unknown agent "${realAgent}"; cloudcode or jetski`)
  process.exit(2)
}
if (realAgent && only && only !== "run-landed") {
  console.error("--agent runs run-landed only")
  process.exit(2)
}

/* ---------- processes ---------- */

const children = []
let tmpDir = null
let browser = null
let startScreen = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function spawnLogged(command, argv, options) {
  const child = spawn(command, argv, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  child.log = ""
  child.stdout.on("data", (chunk) => (child.log += chunk))
  child.stderr.on("data", (chunk) => (child.log += chunk))
  children.push(child)
  return child
}

async function waitHttp(url, child, label, timeout = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) throw new Error(`${label} exited early:\n${child.log.slice(-2000)}`)
    const ok = await new Promise((resolve) => {
      http.get(url, (res) => (res.resume(), resolve(res.statusCode < 500))).on("error", () => resolve(false))
    })
    if (ok) return
    await sleep(200)
  }
  throw new Error(`${label} did not answer at ${url} within ${timeout}ms:\n${child.log.slice(-2000)}`)
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode) return
  const gone = new Promise((resolve) => child.once("exit", resolve))
  try { process.kill(-child.pid, "SIGTERM") } catch {}
  await Promise.race([gone, sleep(3000)])
  if (child.exitCode === null && !child.signalCode) {
    try { process.kill(-child.pid, "SIGKILL") } catch {}
    await Promise.race([gone, sleep(1000)])
  }
}

async function cleanup() {
  await browser?.close().catch(() => {})
  await startScreen?.close()
  for (const child of children) await stopChild(child)
  if (tmpDir && !keep) fs.rmSync(tmpDir, { recursive: true, force: true })
  else if (tmpDir) console.log(`kept ${tmpDir}`)
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => { await cleanup(); process.exit(130) })
}

/* ---------- the app under the editor ---------- */

const APP = `export default function App() {
  return (
    <main className="page">
      <section id="card" className="card p-6 rounded-2xl bg-white">
        <h2 id="title" className="text-lg font-semibold">Pro plan</h2>
        <p id="copy" className="text-base">Plans scale with your team.</p>
      </section>
      <div id="box" className="box rounded-xl bg-blue"></div>
      <div id="tile" className="box rounded-lg bg-white"></div>
      <div id="pill" className="pill bg-blue" style={{ borderRadius: 12 }}></div>
      <ul id="list" className="list">
        {["One", "Two", "Three"].map((label) => <li key={label} className="item">{label}</li>)}
      </ul>
    </main>
  )
}
`

/*
 * The utilities the markup uses, and the ones the scripted agent swaps in, so
 * the computed value always follows the class. Bracket classes are escaped as
 * Tailwind's own output escapes them.
 */
const CSS = `body { margin: 0; font-family: system-ui, sans-serif; background: #f6f7f9; }
.page { padding: 40px; display: grid; gap: 24px; justify-items: start; }
.card { display: grid; gap: 8px; width: 320px; }
.p-6 { padding: 24px; } .p-4 { padding: 16px; }
.rounded-2xl { border-radius: 16px; } .rounded-xl { border-radius: 12px; } .rounded-lg { border-radius: 8px; }
.rounded-3xl { border-radius: 24px; } .rounded-\\[20px\\] { border-radius: 20px; }
.opacity-50 { opacity: 0.5; }
.bg-white { background: #ffffff; } .bg-blue { background: #4a5df9; }
.text-lg { font-size: 18px; line-height: 28px; } .text-base { font-size: 16px; line-height: 24px; }
.font-semibold { font-weight: 600; }
.box { width: 160px; height: 96px; }
.pill { width: 160px; height: 48px; border-radius: 0; }
.list { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; width: 160px; }
.item { padding: 8px 12px; background: #ffffff; }
h2, p { margin: 0; }
`

function writeHost(dir, ports) {
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  write("package.json", JSON.stringify({
    name: "loop-e2e-host",
    private: true,
    type: "module",
    scripts: { dev: "vite" },
    dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
    devDependencies: { vite: "^8.0.0", "@vitejs/plugin-react": "^6.0.0" },
  }, null, 2))
  write("vite.config.js", `import react from "@vitejs/plugin-react"
export default {
  plugins: [react()],
  cacheDir: ${JSON.stringify(path.join(dir, ".vite-cache"))},
  server: { host: "127.0.0.1" },
}
`)
  write("index.html", `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>loop e2e host</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>
</html>
`)
  write("src/main.jsx", `import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App.jsx"
import "./app.css"
createRoot(document.getElementById("root")).render(<StrictMode><App /></StrictMode>)
`)
  write("src/App.jsx", APP)
  write("src/app.css", CSS)
  fs.symlinkSync(DEPS, path.join(dir, "node_modules"), "dir")
}

/** The host's source as the scenarios read and write it. */
function source(dir) {
  const file = path.join(dir, "src", "App.jsx")
  return {
    file,
    reset() {
      if (fs.readFileSync(file, "utf8") !== APP) fs.writeFileSync(file, APP)
    },
    /** What an agent does: one class name for another, in the JSX. */
    swap(from, to) {
      const text = fs.readFileSync(file, "utf8")
      if (!text.includes(from)) throw new Fail(`the source has no "${from}" to replace`)
      fs.writeFileSync(file, text.replace(from, to))
    },
  }
}

async function startVite(dir, home) {
  const port = await freePort()
  const child = spawnLogged(process.execPath, ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort", "--configLoader", "native"], {
    cwd: dir,
    env: { ...process.env, HOME: home, BROWSER: "none" },
  })
  await waitHttp(`http://127.0.0.1:${port}/`, child, "vite")
  return { port, child }
}

/**
 * A start screen in this process, serving MCP on a free port with "Stay on
 * between apps" on, as tools/mcp-app-e2e.mjs starts one. HOME is the tool's
 * own from here on.
 */
async function startHub(home, { port = 0, mcpPort = null, agentEnv = null } = {}) {
  process.env.HOME = home
  const { createStartScreen } = await import("../runtime/start-screen.mjs")
  const mcp = mcpPort ?? (await freePort())
  // The runs this screen holds find and start agents on `agentEnv`, as a
  // start screen does on its own process environment.
  startScreen = await createStartScreen({
    host: "127.0.0.1",
    port,
    preferredPort: port,
    log: () => {},
    mcp: { file: path.join(home, "mcp.json"), port: mcp, agentEnv: { ...process.env, ...(agentEnv ?? {}) } },
  })
  const stay = await fetch(new URL("api/mcp/stay", startScreen.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-designlayer-token": startScreen.mcpToken },
    body: JSON.stringify({ on: true }),
  })
  if (!stay.ok) throw new Error(`the start screen did not take the MCP endpoint (${stay.status})`)
  return { url: startScreen.url, token: startScreen.mcpToken, port: mcp }
}

/** A private editor on free ports (or the ones given, for a restart), under the temp HOME. */
async function startEditor(dir, app, home, hub, ports = null, agentEnv = null) {
  ports ??= { proxy: await freePort(), ws: await freePort(), mcp: hub ? hub.port : await freePort() }
  const config = path.join(dir, "designlayer.config.mjs")
  fs.writeFileSync(config, `export default {
  projectRoot: ${JSON.stringify(dir)},
  host: { tailwind: true },
  app: { port: ${app.port}, open: false },
  ports: { proxy: ${ports.proxy}, ws: ${ports.ws}, mcp: ${ports.mcp} },
}
`)
  const child = spawnLogged(process.execPath, [path.join(ROOT, "cli.mjs"), "--config", config, "--project-root", dir, "--no-start", "--no-open", String(app.port)], {
    cwd: dir,
    env: {
      ...process.env,
      HOME: home,
      DESIGNLAYER_DESK_LABEL: "",
      DESIGNLAYER_CHOOSER_URL: hub ? hub.url : "",
      // Its own token, bound to its folder, as an editor the screen starts gets.
      DESIGNLAYER_MCP_TOKEN: hub ? startScreen.editorToken({ projectRoot: dir }) : "",
      ...(agentEnv ?? {}),
    },
  })
  await waitHttp(`http://127.0.0.1:${ports.proxy}/`, child, "designlayer proxy")
  const start = Date.now()
  while (!/MCP http:\/\/127\.0\.0\.1:\d+\/mcp/.test(child.log)) {
    if (child.exitCode !== null || Date.now() - start > 20000) throw new Error(`the MCP endpoint did not start:\n${child.log.slice(-2000)}`)
    await sleep(100)
  }
  return { url: `http://localhost:${ports.proxy}/`, mcp: `http://127.0.0.1:${ports.mcp}/mcp`, ports, child }
}

/* ---------- the scripted agent ---------- */

function mcpClient(url) {
  let session = null
  let id = 0
  async function rpc(method, params, notification = false) {
    const body = notification ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: (id += 1), method, params }
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify(body),
    })
    session = response.headers.get("mcp-session-id") ?? session
    if (response.status === 202) return null
    const payload = await response.json()
    if (payload.error) throw Object.assign(new Error(payload.error.message), { code: payload.error.code })
    return payload.result
  }
  const json = (result) => JSON.parse(result.content[0].text)
  return {
    async connect() {
      session = null
      await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "loop-e2e", version: "1" } })
      await rpc("notifications/initialized", undefined, true)
    },
    call: (name, input = {}) => rpc("tools/call", { name, arguments: input }),
    /** The next change handed out, or null when the wait timed out. */
    async waitForChange(seconds = 20) {
      const answer = json(await rpc("tools/call", { name: "wait_for_change", arguments: { timeoutSeconds: seconds, batchWindowSeconds: 0.2 } }))
      return answer.timeout ? null : answer.changes?.[0] ?? null
    },
    async resolve(id, resolution, summary, items) {
      const result = await rpc("tools/call", { name: "resolve_change", arguments: { id, resolution, summary, ...(items ? { items } : {}) } })
      if (result.isError) throw new Fail(`resolve_change refused: ${result.content[0].text}`)
      return json(result)
    },
    /** Resolve whatever an earlier scenario left in the queue, so a wait hands out only this one's. */
    async drain() {
      const pending = json(await rpc("tools/call", { name: "list_changes", arguments: {} }))
      for (const change of pending.changes ?? []) await this.resolve(change.id, "rejected", "loop-e2e: left over")
    },
  }
}

/* ---------- reading the page ---------- */

class Fail extends Error {}
const check = (condition, message) => { if (!condition) throw new Fail(message) }

async function until(read, test, label, timeout = 15000) {
  const start = Date.now()
  for (;;) {
    const value = await read()
    if (test(value)) return value
    if (Date.now() - start > timeout) throw new Fail(`${label} (last: ${JSON.stringify(value).slice(0, 400)})`)
    await sleep(100)
  }
}

async function booted(page, timeout = 60000) {
  await page.waitForFunction(() => window.__designlayer?.boot === "attached", null, { timeout }).catch(async () => {
    const phase = await page.evaluate(() => window.__designlayer?.boot ?? "no editor").catch(() => "unreachable")
    throw new Fail(`the editor did not boot (${phase})`)
  })
}

/** Every row of the Changes tab: its word, the fact after it, its tooltips, its sentence. */
const rows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".de-ann-item")].map((row) => ({
      kind: row.classList.contains("de-ann-item--edit") ? "edit" : "note",
      word: row.querySelector(".de-ann-state")?.textContent ?? null,
      detail: row.querySelector(".de-ann-state-detail")?.textContent.replace(/^:\s*/, "") ?? null,
      stateTip: row.querySelector(".de-ann-state-line")?.getAttribute("title") ?? null,
      tip: row.querySelector(".de-ann-item-line")?.getAttribute("title") ?? "",
      line: row.querySelector(".de-ann-item-line")?.textContent.trim() ?? "",
    }))
  )

const words = (list) => list.map((row) => row.word ?? "(unsent)")

/** The toasts on screen, with their kind. */
const toasts = (page) =>
  page.evaluate(() =>
    [...(document.getElementById("designlayer-toaster")?.shadowRoot?.querySelectorAll("[data-sonner-toast]") ?? [])].map((toast) => ({
      type: toast.getAttribute("data-type"),
      text: toast.textContent.trim(),
    }))
  )

/** What the page gives for one property of an app element, and whether a preview sits inline on it. */
const styleOf = (page, id, property) =>
  page.evaluate(([target, name]) => {
    const node = document.getElementById(target)
    return node ? { computed: getComputedStyle(node).getPropertyValue(name), inline: node.style.getPropertyValue(name), className: node.className } : null
  }, [id, property])

async function selectApp(page, id) {
  const box = await page.evaluate((target) => {
    const node = target.startsWith("css:") ? document.querySelector(target.slice(4)) : document.getElementById(target)
    if (!node) return null
    const r = node.getBoundingClientRect()
    return { x: r.left + Math.min(6, r.width / 2), y: r.top + Math.min(6, r.height / 2) }
  }, id)
  check(box, `#${id} is not on the page`)
  await page.click("#de-tab-design")
  await page.mouse.click(box.x, box.y)
  await page
    .waitForFunction(() => document.querySelector("#de-tabpanel-design")?.querySelector(".de-section") !== null, null, { timeout: 8000 })
    .catch(() => { throw new Fail(`selecting #${id} did not fill the Design tab`) })
  await sleep(150)
}

/** Types a value into a Design tab field by its accessible name, as design-panel-e2e does. */
async function typeInto(page, name, value) {
  const handle = await page.evaluateHandle((wanted) => {
    const root = document.querySelector("#de-tabpanel-design")
    return [...(root?.querySelectorAll("input") ?? [])].find((node) => node.getAttribute("aria-label") === wanted && node.getClientRects().length > 0) ?? null
  }, name)
  const input = handle.asElement()
  check(input, `no visible field named "${name}" in the Design tab`)
  await input.click({ clickCount: 3 })
  await input.fill(String(value))
  await page.keyboard.press("Enter")
  await sleep(200)
}

/** A radius edit through the Design panel: the preview on the page, and its row. */
async function editRadius(page, id = "box", value = 20) {
  await selectApp(page, id)
  await typeInto(page, "Corner radius", value)
  const style = await until(() => styleOf(page, id, "border-radius"), (now) => now.computed === `${value}px`, `the page does not preview a ${value}px radius`)
  check(style.inline, "the preview is not an inline declaration")
  await page.click("#de-tab-annotations")
  return style
}

async function pinNote(page, id, text, { enter = true } = {}) {
  // The Notes tool stays on after a note, and a second press turns it off.
  if (enter) await page.locator('[data-designlayer] button[aria-label="Notes"]').click()
  await page.locator(`#${id}`).click()
  const field = page.locator('textarea[placeholder="What should change?"]')
  await field.waitFor({ state: "visible", timeout: 5000 }).catch(() => { throw new Fail(`no note composer opened on #${id}`) })
  await field.fill(text)
  await field.press("Enter")
  await sleep(200)
}

/*
 * Notes outlive the page on purpose: the editor's server keeps a copy
 * (`runtime/app-storage.mjs`), so a fresh browser still lists an earlier
 * scenario's notes. Each scenario starts by deleting them through their rows.
 */
async function clearNotes(page) {
  await page.click("#de-tab-annotations")
  for (let left = 20; left > 0; left -= 1) {
    const row = page.locator(".de-ann-item--note").first()
    if (!(await row.count())) break
    await row.hover()
    await row.locator('button[aria-label="Delete note (undo brings it back)"]').click()
    await sleep(400)
  }
  await until(() => rows(page), (list) => list.length === 0, "an earlier scenario's notes would not leave")
}

async function aimAt(page, target) {
  await page.click("#de-tab-annotations")
  await page.locator(".de-ann-send-to select").selectOption(target)
}

async function pressSend(page) {
  await page.click("#de-tab-annotations")
  const button = page.locator(".de-ann-actions .de-button--primary", { hasText: "Send to agent" })
  await button.waitFor({ state: "visible", timeout: 10000 }).catch(() => { throw new Fail("Send to agent is not offered") })
  await button.click()
}

const rowSays = (page, word, label, timeout = 15000) =>
  until(() => rows(page), (list) => list.length > 0 && list.every((row) => row.word === word), label ?? `the rows never all said ${word}`, timeout)

/* ---------- scenarios ---------- */

const results = []
const timings = []
/** Gaps a scenario found and passed over on purpose, each with its reason. */
const known = []

async function run(name, body, { record = false } = {}) {
  if (only && only !== name) return
  // The demo video is 1280×860, the editor at its default layout.
  const size = record ? { width: 1280, height: 860 } : { width: 1280, height: 800 }
  const options = { viewport: size, permissions: ["clipboard-read", "clipboard-write"] }
  if (record) {
    fs.mkdirSync(SHOTS, { recursive: true })
    options.recordVideo = { dir: SHOTS, size }
  }
  const context = await browser.newContext(options)
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const problems = []
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`))
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text().slice(0, 300)}`)
  })
  const started = Date.now()
  try {
    const detail = await body(page, { problems, context })
    if (shots) {
      fs.mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: path.join(SHOTS, `${name}${hubMode ? "-hub" : ""}${realAgent ? `-${realAgent}` : ""}.png`) })
    }
    results.push({ name, ok: true, ms: Date.now() - started, detail })
    console.log(`  ok   ${name}${detail ? `  (${detail})` : ""}`)
  } catch (error) {
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `fail-${name}${hubMode ? "-hub" : ""}.png`) }).catch(() => {})
    const seen = await rows(page).catch(() => [])
    results.push({ name, ok: false, ms: Date.now() - started, detail: error.message })
    console.log(`  FAIL ${name}\n       ${error.message}\n       rows: ${JSON.stringify(seen).slice(0, 600)}${problems.length ? `\n       ${problems.slice(0, 6).join("\n       ")}` : ""}`)
    if (!(error instanceof Fail)) console.log(error.stack)
  } finally {
    if (!keep) {
      const recorded = page.video()
      await context.close()
      if (recorded) {
        const file = path.join(SHOTS, `${name}${hubMode ? "-hub" : ""}${realAgent ? `-${realAgent}` : ""}.webm`)
        await recorded.saveAs(file).catch(() => {})
        await recorded.delete().catch(() => {})
        console.log(`       video ${file}`)
      }
    }
  }
}

async function main() {
  check(fs.existsSync(path.join(DEPS, "vite")), `no vite under ${DEPS}; set DESIGNLAYER_E2E_DEPS to a node_modules with vite, @vitejs/plugin-react, react, react-dom`)
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-loop-e2e-")))
  const home = path.join(tmpDir, "home")
  const dir = path.join(tmpDir, "app")
  fs.mkdirSync(home, { recursive: true })
  writeHost(dir)
  const src = source(dir)
  const runKit = prepareRuns(tmpDir, dir)
  // What the process that holds runs finds agents on: the fake behind a
  // `cloudcode` shim, or with --agent the real PATH and the real home.
  const agentEnv = realAgent ? runKit.realEnv : runKit.fakeEnv
  // Before HOME moves: the browser is found under the real one.
  browser = await chromium.launch({ headless: !headed })
  const app = await startVite(dir, home)
  let hub = hubMode ? await startHub(home, { agentEnv }) : null
  let editor = await startEditor(dir, app, home, hub, null, agentEnv)
  const agent = mcpClient(editor.mcp)
  await agent.connect()

  console.log(`\nDesignLayer loop  (MCP served by ${hub ? "a start screen" : "the editor"}; editor ${editor.url}; MCP ${editor.mcp}; app ${app.port})`)

  /** A fresh page on the original source, with the agent's queue empty. */
  async function open(page) {
    src.reset()
    await agent.drain()
    await sleep(300)
    await page.goto(editor.url)
    await booted(page)
    await page.waitForSelector("#box", { timeout: 15000 })
    await sleep(500)
    await clearNotes(page)
  }

  /** The common start: a radius edit, sent to the waiting agent, taken. */
  async function sendRadius(page, { target = "current" } = {}) {
    await editRadius(page)
    await aimAt(page, target)
    const pressed = Date.now()
    await pressSend(page)
    await rowSays(page, "Sent", "the row did not say Sent after the send")
    const change = await agent.waitForChange()
    check(change, "wait_for_change handed out nothing")
    const taken = Date.now()
    await rowSays(page, "Working", "the row did not say Working after wait_for_change")
    return { change, pressed, toWorking: Date.now() - taken }
  }

  /** The stack as it is now, for the run scenarios (restart and restack replace it). */
  const stack = {
    get editor() { return editor },
    get hub() { return hub },
    /** A fresh editor (and with --hub a fresh start screen) on another agent environment. */
    async restack(env) {
      if (hub) {
        await startScreen.close()
        startScreen = null
        hub = await startHub(home, { agentEnv: env })
      }
      await stopChild(editor.child)
      editor = await startEditor(dir, app, home, hub, null, env)
    },
  }
  const runs = runScenarios({ src, stack, runKit, home, dir, openPage: open })

  if (realAgent) {
    await runs.real()
    return reportAndExit()
  }

  await run("landed", async (page) => {
    await open(page)
    const { change, toWorking } = await sendRadius(page)
    check(/rounded-\[20px\]/.test(change.brief), "the brief does not name the Tailwind class to use")
    const wrote = Date.now()
    src.swap("rounded-xl", "rounded-[20px]")
    await rowSays(page, "Done", "the row did not say Done after the hot update")
    const toDone = Date.now() - wrote
    const style = await styleOf(page, "box", "border-radius")
    check(!style.inline, `the preview is still inline after the landing (${style.inline})`)
    check(style.computed === "20px", `the page gives ${style.computed}, not 20px`)
    check(style.className.includes("rounded-[20px]"), "the element did not take the new class (no hot update?)")
    check((await toasts(page)).every((toast) => !/^Your agent/.test(toast.text)), "a settle toast came before resolve_change")
    const summary = "Rounded the plan card's corners to 20px with rounded-[20px]."
    await agent.resolve(change.id, "applied", summary)
    const shown = await until(() => toasts(page), (list) => list.some((toast) => toast.text.includes(summary)), "no toast quotes the summary")
    await sleep(1500)
    const quoting = (await toasts(page)).filter((toast) => toast.text.includes(summary))
    check(quoting.length === 1, `${quoting.length} toasts quote the summary`)
    check((await rows(page))[0].word === "Done", "the row left Done after the resolve")
    timings.push({ scenario: "landed", toWorking, toDone })
    return `Working ${toWorking} ms after the wait returned; Done ${toDone} ms after the source write; toast "${shown.find((t) => t.text.includes(summary)).text.slice(0, 80)}"`
  }, { record: video })

  await run("adapted", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    src.swap("rounded-xl", "rounded-3xl")
    await agent.resolve(change.id, "applied", "Used rounded-3xl, the nearest step in the scale.")
    const list = await rowSays(page, "Adapted", "the row did not say Adapted", 20000)
    check(/now 24px/.test(list[0].detail ?? ""), `the row does not say what the page gives now: ${list[0].detail}`)
    check(/You set 20px/.test(list[0].stateTip ?? ""), `the tooltip does not say what was set: ${list[0].stateTip}`)
    const style = await styleOf(page, "box", "border-radius")
    check(!style.inline && style.computed === "24px", `the page shows ${style.computed} (inline ${style.inline || "none"}), not the source's 24px`)
    return `Adapted: ${list[0].detail}`
  })

  await run("not-applied", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    const resolved = Date.now()
    await agent.resolve(change.id, "applied", "Done.")
    const list = await rowSays(page, "Not applied", "the row did not say Not applied", 20000)
    const after = Date.now() - resolved
    check(/still 12px/.test(list[0].detail ?? ""), `the row does not say what the page still gives: ${list[0].detail}`)
    const style = await styleOf(page, "box", "border-radius")
    check(!style.inline && style.computed === "12px", `the preview stayed (computed ${style.computed}, inline ${style.inline || "none"})`)
    return `Not applied: ${list[0].detail}, ${after} ms after the resolve`
  })

  await run("rejected", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    const reason = "The design system has no 20px radius; kept 12px."
    await agent.resolve(change.id, "rejected", reason)
    const list = await rowSays(page, "Rejected", "the row did not say Rejected")
    check((list[0].detail ?? "").includes(reason), `the row does not give the reason: ${list[0].detail}`)
    const style = await styleOf(page, "box", "border-radius")
    check(style.inline && style.computed === "20px", "the preview did not stay after a rejection")
    const toast = await until(() => toasts(page), (now) => now.some((t) => t.text.includes(reason)), "no toast for the rejection")
    const kind = toast.find((t) => t.text.includes(reason)).type
    check(kind === "error", `the rejection toast is ${kind}, not error`)
    return `Rejected: ${list[0].detail}; error toast`
  })

  await run("note-items", async (page) => {
    await open(page)
    await pinNote(page, "title", "Make the heading bolder")
    await pinNote(page, "copy", "Shorten this line", { enter: false })
    await page.keyboard.press("Escape")
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent", "the notes did not say Sent")
    const change = await agent.waitForChange()
    check(change, "wait_for_change handed out nothing")
    check(/### 1\./.test(change.brief) && /### 2\./.test(change.brief), "the brief does not number two items")
    const note = "The line is already at its shortest."
    await agent.resolve(change.id, "applied", "Made the heading bolder.", [{ number: 2, resolution: "rejected", note }])
    const list = await until(() => rows(page), (now) => words(now).join() === "Done,Rejected", "the rows did not settle as Done, Rejected")
    check((list[1].detail ?? "").includes(note), `row 2 does not give the item's note: ${list[1].detail}`)
    const toast = await until(() => toasts(page), (now) => now.some((t) => /1 done, 1 rejected/.test(t.text)), "the toast does not say the counts")
    return `Done, Rejected: ${list[1].detail}; toast "${toast.find((t) => /1 done/.test(t.text)).text.slice(0, 70)}"`
  })

  await run("forwarded", async (page) => {
    await open(page)
    const { change } = await sendRadius(page, { target: "new" })
    check(change.startNewSession === true, "a send for a new chat did not ask for a new session")
    await agent.resolve(change.id, "forwarded", "Started a new session for it.")
    await sleep(3000)
    const held = await rows(page)
    check(held[0].word === "Working", `after forwarded the row says ${held[0].word}`)
    check((await toasts(page)).every((t) => !/^Your agent/.test(t.text)), "forwarded raised a settle toast")
    src.swap("rounded-xl", "rounded-[20px]")
    await agent.resolve(change.id, "applied", "Rounded the corners to 20px.")
    await rowSays(page, "Done", "the row did not say Done after the session resolved applied")
    return "Working through forwarded, Done after applied"
  })

  await run("second-send", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    src.swap("rounded-xl", "rounded-[20px]")
    await rowSays(page, "Done")
    await agent.resolve(change.id, "applied", "Rounded the corners.")
    const doneLine = (await rows(page))[0].line
    await selectApp(page, "tile")
    await typeInto(page, "Corner radius", 24)
    await page.click("#de-tab-annotations")
    await until(() => rows(page), (now) => now.length === 2, "the second edit made no row")
    await pressSend(page)
    const list = await until(() => rows(page), (now) => now.length === 1 && now[0].word === "Sent", "the done row did not leave on the second send")
    const next = await agent.waitForChange()
    check(next && next.id !== change.id, "the second send did not reach the agent as a new change")
    check(!next.brief.includes(doneLine), "the second brief carries the done row")
    check(!/Sent before/.test(next.brief), "the second brief marks something as sent before")
    await agent.resolve(next.id, "rejected", "loop-e2e: done")
    return `one row left (${list[0].line}); the brief has one item`
  })

  await run("remove-after-send", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    src.swap("rounded-xl", "rounded-[20px]")
    await rowSays(page, "Done")
    const remove = page.locator('.de-ann-item button[aria-label="Remove from list (takes the preview off)"]')
    await page.locator(".de-ann-item").first().hover()
    await remove.click()
    await until(() => rows(page), (now) => now.length === 0, "the ✕ did not take the row off")
    await sleep(800)
    const style = await styleOf(page, "box", "border-radius")
    check(!style.inline && style.computed === "20px", `the ✕ wrote back over the code (computed ${style.computed}, inline ${style.inline || "none"})`)
    await agent.resolve(change.id, "applied", "Rounded the corners.")
    return "row gone, the page still gives 20px with no inline value"
  })

  await run("undo-after-landing", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    src.swap("rounded-xl", "rounded-[20px]")
    await rowSays(page, "Done")
    await agent.resolve(change.id, "applied", "Rounded the corners.")
    await page.mouse.click(1000, 700)
    await page.keyboard.press("Meta+z")
    await sleep(1200)
    const style = await styleOf(page, "box", "border-radius")
    check(!style.inline, `Cmd+Z put a preview back over the landed code (inline ${style.inline})`)
    check(style.computed === "20px", `after Cmd+Z the page gives ${style.computed}, not the code's 20px`)
    const list = await rows(page)
    check(list.length === 1 && list[0].word === "Done", `after Cmd+Z the rows are ${JSON.stringify(words(list))}`)
    // The same keys on an unsent edit do revert it, so the press above reached the editor.
    await selectApp(page, "tile")
    await typeInto(page, "Corner radius", 24)
    await until(() => styleOf(page, "tile", "border-radius"), (now) => now.computed === "24px", "the tile does not preview 24px")
    await page.mouse.click(1000, 700)
    await page.keyboard.press("Meta+z")
    const tile = await until(() => styleOf(page, "tile", "border-radius"), (now) => now.computed === "8px", "Cmd+Z did not undo an unsent edit, so the check above proves nothing")
    const box = await styleOf(page, "box", "border-radius")
    check(!box.inline && box.computed === "20px", "the second Cmd+Z brought the landed box's preview back")
    return `Cmd+Z after the landing is a no-op on the landed edit (no inline value, 20px, row Done); the same keys undo an unsent edit`
  })

  await run("remove-working", async (page) => {
    await open(page)
    const { change } = await sendRadius(page)
    await page.locator(".de-ann-item").first().hover()
    await page.locator('.de-ann-item button[aria-label="Remove from list (takes the preview off)"]').click()
    await until(() => rows(page), (now) => now.length === 0, "the ✕ did not take the row off")
    const style = await styleOf(page, "box", "border-radius")
    check(!style.inline, `the preview stayed on the page after its row left (inline ${style.inline})`)
    check(style.computed === "12px", `the page gives ${style.computed}, not the code's 12px`)
    await agent.resolve(change.id, "rejected", "loop-e2e: taken off")
    return "row and preview gone; the page gives the code's 12px; nothing written back"
  })

  /*
   * Review finding B1. The element's radius comes from the code's own `style`
   * prop, as React writes it: one inline declaration, the same kind of thing
   * as the writer's preview. The probe must never take it off.
   */
  await run("code-inline", async (page) => {
    await open(page)
    await editRadius(page, "pill", 20)
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent")
    const change = await agent.waitForChange()
    check(change, "wait_for_change handed out nothing")
    await rowSays(page, "Working")
    src.swap("borderRadius: 12", "borderRadius: 20")
    await sleep(1500)
    await agent.resolve(change.id, "applied", "Set the pill's radius to 20px in its style prop.")
    const list = await rowSays(page, "Done", "the row did not say Done on the agent's word", 20000)
    await sleep(1000)
    const style = await styleOf(page, "pill", "border-radius")
    check(style.computed === "20px", `the page gives ${style.computed}, not the code's 20px (inline ${style.inline || "none"})`)
    check(style.inline === "20px", "the code's inline value was taken off the page")
    return `Done (${list[0].stateTip}); the code's inline 20px stays`
  })

  await run("code-inline-early", async (page) => {
    await open(page)
    await editRadius(page, "pill", 0)
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent")
    const change = await agent.waitForChange()
    check(change, "wait_for_change handed out nothing")
    await rowSays(page, "Working")
    await sleep(2500)
    const list = await rows(page)
    check(list[0].word === "Working", `before the agent did anything the row says ${list[0].word}`)
    const style = await styleOf(page, "pill", "border-radius")
    check(style.inline === "0px", `the preview left the page before the agent acted (inline ${style.inline || "none"})`)
    await agent.resolve(change.id, "rejected", "loop-e2e: done")
    return "still Working after 2.5 s, preview kept"
  })

  /* Review finding B2. The captured selector counts siblings: `li:nth-of-type(2)`. */
  await run("delete-in-list", async (page) => {
    await open(page)
    // A press on the canvas, with nothing in the chrome focused: the editor
    // cancels the press, so a tab or field focused before would keep the keys.
    await page.evaluate(() => document.activeElement?.blur())
    const item = await page.evaluate(() => {
      const r = document.querySelector("#list > li:nth-child(2)").getBoundingClientRect()
      return { x: r.left + 6, y: r.top + 6 }
    })
    await page.mouse.click(item.x, item.y)
    await sleep(300)
    await page.keyboard.press("Delete")
    await until(
      () => page.evaluate(() => [...document.querySelectorAll("#list > li")].filter((li) => getComputedStyle(li).display !== "none").map((li) => li.textContent)),
      (shown) => shown.join() === "One,Three",
      "Delete did not take the 2nd item off the page"
    )
    await page.click("#de-tab-annotations")
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent")
    const change = await agent.waitForChange()
    check(change, "wait_for_change handed out nothing")
    await rowSays(page, "Working")
    src.swap('"One", "Two", "Three"', '"One", "Three"')
    await rowSays(page, "Done", "the row did not say Done after the code dropped the item")
    await agent.resolve(change.id, "applied", "Removed the second item.")
    await sleep(6500)
    const list = await rows(page)
    check(list[0].word === "Done", `after the resolve and the grace the row says ${list[0].word}: ${list[0].detail ?? ""}`)
    const shown = await page.evaluate(() => [...document.querySelectorAll("#list > li")].map((li) => `${li.textContent}${getComputedStyle(li).display === "none" ? " (hidden)" : ""}`))
    check(shown.join() === "One,Three", `the list shows ${shown.join()}`)
    return "Done before the resolve and still Done after the grace; the list shows One, Three"
  })

  await run("quiet", async (page) => {
    const asks = []
    page.on("request", (request) => {
      if (/\/__designlayer\/changes\b/.test(request.url())) asks.push(Date.now())
    })
    await open(page)
    await sleep(10000)
    check(asks.length === 0, `${asks.length} requests to /changes with nothing in flight`)
    await pinNote(page, "title", "Make the heading bolder")
    await page.keyboard.press("Escape")
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent")
    const from = asks.length
    await sleep(5000)
    const inFlight = asks.length - from
    check(inFlight >= 3 && inFlight <= 7, `${inFlight} requests in 5 s with one send in flight`)
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true })
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await sleep(1200)
    const hiddenFrom = asks.length
    await sleep(4000)
    const hidden = asks.length - hiddenFrom
    check(hidden === 0, `${hidden} requests while the page was hidden`)
    await page.evaluate(() => {
      delete document.hidden
      delete document.visibilityState
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await until(() => Promise.resolve(asks.length), (count) => count > hiddenFrom + hidden, "polling did not come back when the page was shown")
    const change = await agent.waitForChange()
    await agent.resolve(change.id, "applied", "Made the heading bolder.")
    await rowSays(page, "Done")
    await sleep(3000)
    const settledFrom = asks.length
    await sleep(3000)
    check(asks.length === settledFrom, `${asks.length - settledFrom} requests after the change settled`)
    return `0 in 10 s idle; ${inFlight} in 5 s in flight; 0 hidden; 0 after Done`
  })

  await run("old-server", async (page, { problems }) => {
    const asks = []
    await page.route("**/__designlayer/changes*", (route) => {
      asks.push(Date.now())
      return route.fulfill({ status: 404, contentType: "text/plain", body: "not found" })
    })
    await open(page)
    await pinNote(page, "title", "Make the heading bolder")
    await page.keyboard.press("Escape")
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent")
    const change = await agent.waitForChange()
    await agent.resolve(change.id, "applied", "Made the heading bolder.")
    await sleep(5000)
    const list = await rows(page)
    check(list.every((row) => row.word === "Sent"), `rows say ${JSON.stringify(words(list))}`)
    check(asks.length <= 1, `the page asked ${asks.length} times`)
    check((await toasts(page)).every((t) => t.type !== "error"), "an error toast")
    // The browser itself logs a failed load; the page must add nothing of its own.
    const own = problems.filter((line) => !/Failed to load resource/.test(line))
    check(!own.length, `console: ${own.join(" | ")}`)
    return `rows Sent, ${asks.length} request, no error toast, no console error of the page's own`
  })

  await run("outside-options", async (page) => {
    await open(page)
    // The agent connected at the start, so the page opens its command poll
    // on its first status read; nothing frames this page.
    const proposing = agent.call("propose_options", {
      selector: "#card",
      options: [
        { name: "Roomy", styles: { padding: "32px" } },
        { name: "Compact", styles: { padding: "12px" } },
      ],
    })
    const bar = page.locator(".de-agent-options")
    const asked = Date.now()
    await bar.waitFor({ state: "visible", timeout: 15000 }).catch(() => { throw new Fail("no options bar on the page") })
    const toBar = Date.now() - asked
    const boxes = await page.evaluate(() => {
      const read = (node) => { const box = node.getBoundingClientRect(); return { top: box.top, bottom: box.bottom, height: box.height } }
      return { bar: read(document.querySelector(".de-agent-options")), card: read(document.getElementById("card")) }
    })
    check(boxes.bar.bottom <= boxes.card.top || boxes.bar.top >= boxes.card.bottom, `the bar covers the card: ${JSON.stringify(boxes)}`)
    check(Math.round(boxes.bar.height) === 36, `the bar is ${boxes.bar.height}px tall, not one 36px line`)
    await bar.locator('[data-de-option="1"]').hover()
    const compact = await styleOf(page, "card", "padding")
    check(compact.computed === "12px", `hovering Compact previews ${compact.computed}`)
    await page.mouse.move(5, 5)
    const back = await styleOf(page, "card", "padding")
    check(back.computed === "24px" && !back.inline, `leaving the bar left ${back.computed} (inline ${back.inline || "none"})`)
    await bar.locator('[data-de-option="0"]').hover()
    await bar.locator('[data-de-option="0"]').click()
    const result = await proposing
    const data = result.structuredContent
    check(data?.picked === "Roomy", `the tool returned ${JSON.stringify(data)}`)
    check(data.edit?.some((change) => change.property === "padding" && change.to === "32px"), `the edit is ${JSON.stringify(data.edit)}`)
    // Its exit copy (`playExit`) fades for 150 ms under the same class; the bar itself is gone at once.
    check((await page.locator(".de-agent-options:not([data-de-leaving])").count()) === 0, "the bar stayed after the pick")
    await page.click("#de-tab-annotations")
    const list = await until(() => rows(page), (now) => now.length === 1, "the kept option is not one row on the Changes tab")
    check(list[0].kind === "edit", `the row is a ${list[0].kind}`)
    const unsent = await until(
      async () => (await agent.call("list_unsent", {})).structuredContent,
      (now) => now?.count === 1,
      "list_unsent does not see the kept option"
    )
    check(/32px/.test(unsent.brief), "the unsent brief does not carry the kept value")
    // The outside agent says what it is doing; the change reads it as `outside`.
    await aimAt(page, "current")
    await pressSend(page)
    const change = await agent.waitForChange()
    check(change, "wait_for_change handed out nothing")
    const reported = await agent.call("update_change", { id: change.id, activity: "Editing App.jsx", files: ["src/App.jsx"] })
    check(!reported.isError, `update_change refused: ${reported.content[0].text}`)
    const state = await (await fetch(new URL(`__designlayer/changes?ids=${change.id}`, editor.url))).json()
    check(state.changes[0].outside?.activity === "Editing App.jsx", `the change does not carry the activity: ${JSON.stringify(state.changes[0])}`)
    await agent.resolve(change.id, "rejected", "loop-e2e: options checked")
    return `bar ${toBar} ms after the call; kept Roomy (padding 24px → 32px); list_unsent 1; outside activity on ${change.id}`
  })

  await runs.fake()

  /*
   * Without --hub the queue lives in the editor, and so does the proxy that
   * carries Vite's hot-update socket: when the editor goes, Vite's client
   * sees its server go and reloads the page once it is back. A typed note
   * survives that (the editor's server keeps notes); a sent edit does not,
   * because sent edits are not kept across a reload (roadmap phase 1, 5.7, not
   * built). So the note is what proves the row here, and a lost edit row is
   * reported as a known gap rather than failed.
   */
  await run("restart", async (page) => {
    const asks = []
    let loads = 0
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) loads += 1
    })
    page.on("request", (request) => {
      if (/\/__designlayer\/changes\b/.test(request.url())) asks.push(Date.now())
    })
    // Whether the server marks an away queue (`away: true` beside "unknown").
    let sawAway = false
    page.on("response", async (response) => {
      if (!/\/__designlayer\/changes\b/.test(response.url())) return
      const body = await response.json().catch(() => null)
      if (body?.changes?.some((entry) => entry?.away === true)) sawAway = true
    })
    if (awayShim) {
      // What a server with the marker answers once the queue is away.
      await page.route("**/__designlayer/changes*", async (route) => {
        const response = await route.fetch()
        const body = await response.json()
        for (const entry of body.changes ?? []) if (entry.state === "unknown") entry.away = true
        await route.fulfill({ response, json: body })
      })
    }
    await open(page)
    await editRadius(page)
    await pinNote(page, "title", "Make the heading bolder")
    await page.keyboard.press("Escape")
    await aimAt(page, "current")
    await pressSend(page)
    await rowSays(page, "Sent")
    check(await agent.waitForChange(), "wait_for_change handed out nothing")
    await rowSays(page, "Working")
    const loadsBefore = loads
    // The process that holds the queue: the start screen with --hub, else the editor.
    if (hub) {
      const port = Number(new URL(hub.url).port)
      await startScreen.close()
      startScreen = null
      hub = await startHub(home, { port, mcpPort: hub.port })
    } else {
      await stopChild(editor.child)
      editor = await startEditor(dir, app, home, null, editor.ports, agentEnv)
    }
    await sleep(3000)
    if (hub && awayShim) {
      /*
       * The shim turns every "unknown" into an away one, the rejoined start
       * screen's honest answer included: the page must keep the last state and
       * keep asking, which is all this run can show.
       */
      const from = asks.length
      await sleep(25000)
      const list = await rows(page)
      check(list.every((row) => row.word === "Working"), `with the queue away the rows left their last state: ${JSON.stringify(words(list))}`)
      check(asks.length - from >= 2, `the page stopped asking while the queue was away (${asks.length - from} requests in 25 s)`)
      return `queue away: rows kept Working, ${asks.length - from} requests in 25 s (backing off)${sawAway ? "" : "; no away answer seen"}`
    }
    // With --hub the restarted start screen still accepts the token the editor
    // was started with (kept in the state folder), so the editor rejoins and
    // its empty queue answers "not known" below, rather than the page waiting
    // on an away queue for good.
    const reloaded = loads > loadsBefore
    if (reloaded) {
      await booted(page)
      await page.click("#de-tab-annotations")
    }
    const unknown = (row) => row.word === "Sent" && /not known/.test(row.stateTip ?? "")
    const list = await until(
      () => rows(page),
      (now) => now.some((row) => row.kind === "note") && now.every(unknown),
      hub ? "after the start screen restarted the editor did not rejoin it: the rows do not say Sent with the result not known" : "after the restart the rows do not say Sent with the result not known",
      30000
    )
    const editKept = list.some((row) => row.kind === "edit")
    if (hub) check(!reloaded && editKept, `with --hub the page ${reloaded ? "reloaded" : "kept going"} and the edit row ${editKept ? "stayed" : "went"}`)
    if (!editKept) known.push("restart: the page reloaded (Vite's socket runs through the restarted editor) and the sent edit row went with it; sent edits are not kept across a reload (spec 5.7)")
    await sleep(2000)
    const from = asks.length
    await sleep(4000)
    check(asks.length === from, `${asks.length - from} requests to /changes in 4 s after the change became unknown`)
    return `${reloaded ? "page reloaded; " : ""}${list.length} row(s) Sent, tooltip "${list[0].stateTip}"; 0 requests in 4 s after`
  })

  await runs.environments()

  return reportAndExit()
}

function reportAndExit() {
  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`)
  for (const gap of known) console.log(`known gap: ${gap}`)
  if (timings.length) console.log(`timings: ${timings.map((t) => (t.sendToDone !== undefined ? `${t.scenario}: Send→Done ${t.sendToDone} ms` : `${t.scenario}: wait→Working ${t.toWorking} ms, source write→Done ${t.toDone} ms`)).join("; ")}`)
  return failed.length
}

/* ---------- runs: DesignLayer starts the agent ---------- */

/**
 * What the run scenarios need on disk: a git history for the checkpoint, a
 * `cloudcode` shim that starts the fake agent, the script file it reads every
 * turn, the log it writes, and the two agent environments.
 */
function prepareRuns(tmp, dir) {
  const git = (...argv) => spawnSync("git", ["-c", "user.name=loop-e2e", "-c", "user.email=loop-e2e@example.com", "-c", "commit.gpgsign=false", ...argv], { cwd: dir, stdio: "ignore" })
  // The checkpoint is a git tree: the project must be a repository, and what
  // the tool itself writes there must not count as the run's change.
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n.vite-cache\n.designlayer\ndesignlayer.config.mjs\n")
  /*
   * A real agent loads its global settings too, and a person's may name an
   * MCP server that points at their live editor. This project's own settings
   * turn those off (and the browser servers, which only slow a turn down).
   */
  const off = { type: "remote", url: "http://127.0.0.1:9/mcp", enabled: false }
  fs.writeFileSync(path.join(dir, "cloudcode.jsonc"), `${JSON.stringify({ mcp: { "design-editor": off, designlayer: off, playwright: off, agentation: off } }, null, 2)}\n`)
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-q", "-m", "first")

  const bin = path.join(tmp, "bin")
  fs.mkdirSync(bin, { recursive: true })
  const shim = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGENT)} "$@"\n`
  fs.writeFileSync(path.join(bin, "cloudcode"), shim, { mode: 0o755 })
  const scriptFile = path.join(tmp, "agent-script.json")
  const logFile = path.join(tmp, "agent-log.jsonl")
  fs.writeFileSync(scriptFile, JSON.stringify({ steps: [{ say: "Nothing to do." }] }))
  const fake = { FAKE_ACP_MODE: "mcp-http", FAKE_ACP_SCRIPT_FILE: scriptFile, FAKE_ACP_LOG: logFile }
  return {
    bin,
    shim,
    fakeEnv: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, ...fake },
    realEnv: { DESIGNLAYER_AGENT_HOME: REAL_HOME },
    fake,
    /** What the fake agent does in its next turn. */
    script(steps) {
      fs.writeFileSync(scriptFile, JSON.stringify({ steps }))
    },
    /** The prompts the fake agent got, oldest first. */
    prompts() {
      if (!fs.existsSync(logFile)) return []
      return fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
        .filter((entry) => entry.method === "session/prompt")
        .map((entry) => (entry.params?.prompt ?? []).map((block) => block.text ?? "").join(""))
    },
  }
}

/** The run card as the designer sees it, or null when there is none. */
const runCard = (page) =>
  page.evaluate(() => {
    const node = document.querySelector(".de-run")
    if (!node || node.hidden || !node.getClientRects().length) return null
    const line = node.querySelector(".de-run-line")
    return {
      state: node.dataset.deRunState ?? null,
      name: node.querySelector(".de-run-name")?.textContent ?? "",
      word: node.querySelector(".de-run-state")?.textContent ?? "",
      line: line && !line.hidden ? line.textContent : "",
      danger: line?.classList.contains("de-run-line--danger") ?? false,
      time: node.querySelector(".de-run-time:not([hidden])")?.textContent ?? "",
      buttons: [...node.querySelectorAll("button")]
        .filter((button) => !button.classList.contains("de-run-toggle") && button.getClientRects().length > 0)
        .map((button) => button.textContent.trim()),
    }
  })

const cardSays = (page, word, label, timeout = 15000) =>
  until(() => runCard(page), (card) => card?.word === word, label ?? `the run card never said ${word}`, timeout)

/** A visible button on the run card, by its exact words. */
const cardButton = (page, words) => page.locator(".de-run button:visible", { hasText: new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }).first()

/** The run's own change, read from this tool's editor (never a running one). */
async function serverChange(editor, id) {
  const response = await fetch(`${editor.url}__designlayer/changes?ids=${encodeURIComponent(id)}`)
  const body = await response.json()
  return body.changes?.find((entry) => entry?.id === id) ?? null
}

async function runLog(editor, runId) {
  const response = await fetch(`${editor.url}__designlayer/agent/run?id=${encodeURIComponent(runId)}`)
  return response.ok ? (await response.json()).run : null
}

function runScenarios({ src, stack, runKit, home, dir, openPage }) {
  /** Send to = the agent, with a policy; waits for the option the server lists. */
  async function aimAtAgent(page, agentId = "cloudcode", policy = "edits") {
    await page.click("#de-tab-annotations")
    await page
      .waitForSelector(`.de-ann-send-to select option[value="agent:${agentId}"]`, { state: "attached", timeout: 10000 })
      .catch(() => { throw new Fail(`Send to does not list agent:${agentId}`) })
    await page.locator(".de-ann-send-to select").selectOption(`agent:${agentId}`)
    const policyRow = page.locator(".de-ann-policy select")
    await policyRow.waitFor({ state: "visible", timeout: 5000 }).catch(() => { throw new Fail("the Agent may row did not show for an agent target") })
    await policyRow.selectOption(policy)
  }

  /** Presses Send and returns the route's answer (changeId, runId, message). */
  async function sendRun(page) {
    const answered = page.waitForResponse((response) => /\/__designlayer\/agent$/.test(response.url()) && response.request().method() === "POST", { timeout: 15000 })
    const pressed = Date.now()
    await pressSend(page)
    const body = await (await answered).json()
    check(body.ok, `the send was refused: ${body.message}`)
    check(body.outcome === "started" && body.runId && body.changeId, `the send did not start a run: ${JSON.stringify(body)}`)
    return { ...body, pressed }
  }

  /** Waits until the server says the change settled, so a scenario leaves nothing running. */
  async function settled(changeId, timeout = 30000) {
    return until(() => serverChange(stack.editor, changeId), (change) => change && !["sent", "working"].includes(change.state) && (!change.run || !["queued", "starting", "working", "permission"].includes(change.run.state)) && change.run?.undo !== "saving", `change ${changeId} never settled`, timeout)
  }

  /*
   * CloudCode 1.0.22's own tool calls, as its ACP traces show them (Nov 26):
   * the tool's name as the title while a call runs, then a result label: the
   * bare path, the bash description, or "" for an MCP call. The file is not
   * written; the run settles from the agent's resolve_change.
   */
  function cloudCodeCalls(file) {
    const u = (sessionUpdate, toolCallId, title, kind, status, extra = {}) => ({ update: { sessionUpdate, toolCallId, title, kind, status, ...extra } })
    const wait = { sleep: 1800 }
    const short = { sleep: 300 }
    const bash = { command: "git status --short", description: "Check short git status in project folder" }
    const summary = "Rounded the box's corners."
    return [
      u("tool_call", "r1", "read", "read", "pending", { locations: [], rawInput: {} }), short,
      u("tool_call_update", "r1", "read", "read", "in_progress", { locations: [{ path: file }], rawInput: { filePath: file } }), wait,
      u("tool_call_update", "r1", "src/App.jsx", "read", "completed", { locations: null, rawInput: { filePath: file } }),
      u("tool_call", "t1", "tool_find", "other", "pending", { locations: [], rawInput: {} }),
      u("tool_call_update", "t1", "tool_find", "other", "in_progress", { locations: [], rawInput: { group: "designlayer-run" } }), short,
      u("tool_call_update", "t1", "Loaded 14 tools", "other", "completed", { locations: null, rawInput: { group: "designlayer-run" } }),
      u("tool_call", "s1", "skill", "other", "pending", { locations: [], rawInput: {} }),
      u("tool_call_update", "s1", "skill", "other", "in_progress", { locations: [], rawInput: { name: "portable-content-design" } }), short,
      u("tool_call_update", "s1", "Loaded skill: portable-content-design", "other", "completed", { locations: null, rawInput: { name: "portable-content-design" } }),
      u("tool_call", "e1", "edit", "edit", "pending", { locations: [], rawInput: {} }), short,
      u("tool_call_update", "e1", "edit", "edit", "in_progress", { locations: [{ path: file }], rawInput: { filePath: file } }), wait,
      u("tool_call_update", "e1", "src/App.jsx", "edit", "completed", { locations: null, rawInput: { filePath: file } }),
      u("tool_call", "b1", "bash", "execute", "pending", { locations: [], rawInput: {} }),
      u("tool_call_update", "b1", "bash", "execute", "in_progress", { locations: [], rawInput: bash }), short,
      u("tool_call_update", "b1", bash.description, "execute", "completed", { locations: null, rawInput: bash }),
      u("tool_call", "m1", "designlayer-run_resolve_change", "other", "pending", { locations: [], rawInput: {} }),
      u("tool_call_update", "m1", "designlayer-run_resolve_change", "other", "in_progress", { locations: [], rawInput: { resolution: "applied", summary } }), wait,
      { resolve: { resolution: "applied", summary } },
      u("tool_call_update", "m1", "", "other", "completed", { locations: null, rawInput: { resolution: "applied", summary } }),
      { say: summary },
    ]
  }

  const replaceRadius = (delayMs = 1200) => ({ replace: "src/App.jsx", from: "rounded-xl", to: "rounded-[20px]", delayMs })

  async function fake() {
    await run("run-landed", async (page) => {
      await openPage(page)
      const summary = "Rounded the box's corners to 20px with rounded-[20px]."
      runKit.script([replaceRadius(1500), { sleep: 3000 }, { say: summary }])
      await editRadius(page)
      await aimAtAgent(page)
      const sent = await sendRun(page)
      await rowSays(page, "Working", "the row did not say Working after the send")
      const toWorking = Date.now() - sent.pressed
      const working = await until(() => runCard(page), (card) => card?.word === "Working" && /Editing src\/App\.jsx/.test(card.line), "the card did not show the agent working with an activity line")
      check(working.name === "CloudCode", `the card names ${working.name}`)
      check(working.buttons.includes("Stop"), `the live card offers ${JSON.stringify(working.buttons)}`)
      await rowSays(page, "Done", "the row did not say Done after the agent's edit hot-updated", 15000)
      const toDone = Date.now() - sent.pressed
      const midCard = await runCard(page)
      check(midCard.word === "Working", `the row said Done only once the card said ${midCard.word}; the landing should come first`)
      const style = await styleOf(page, "box", "border-radius")
      check(!style.inline && style.computed === "20px" && style.className.includes("rounded-[20px]"), `after the hot update the page gives ${style.computed} (inline ${style.inline || "none"})`)
      const done = await cardSays(page, "Done", "the card did not say Done when the turn ended", 15000)
      check(/Changed App\.jsx/.test(done.line), `the done card says "${done.line}"`)
      await until(() => toasts(page), (list) => list.some((toast) => toast.text.includes(summary)), "no toast quotes the agent's last words")
      await sleep(1500)
      const quoting = (await toasts(page)).filter((toast) => toast.text.includes(summary))
      check(quoting.length === 1, `${quoting.length} toasts quote the summary`)
      check((await rows(page))[0].word === "Done", "the row left Done after the run settled")
      await settled(sent.changeId)
      timings.push({ scenario: `run-landed (fake${stack.hub ? ", hub" : ""})`, sendToDone: toDone })
      return `Working ${toWorking} ms after Send; row Done ${toDone} ms after Send while the card said Working; card "${done.word}: ${done.line}"; send toast "${sent.message}"`
    }, { record: video && !realAgent })

    await run("run-real-titles", async (page) => {
      await openPage(page)
      runKit.script(cloudCodeCalls(path.join(dir, "src", "App.jsx")))
      await editRadius(page)
      await aimAtAgent(page)
      const sent = await sendRun(page)
      const lines = []
      const deadline = Date.now() + 40000
      for (;;) {
        const card = await runCard(page)
        if (card?.line && lines.at(-1) !== card.line && card.word !== "Done") lines.push(card.line)
        if (card?.word === "Done" || card?.word === "Stopped") break
        if (Date.now() > deadline) throw new Fail(`the replayed run did not end; the card said ${JSON.stringify(lines)}`)
        await sleep(100)
      }
      const bare = lines.filter((line) => !/\s/.test(line))
      check(bare.length === 0, `the card's second line showed a bare name: ${JSON.stringify(bare)} (all: ${JSON.stringify(lines)})`)
      const wanted = ["Reading src/App.jsx", "Editing src/App.jsx", "Reporting the result to DesignLayer"]
      let at = -1
      for (const line of wanted) {
        const index = lines.indexOf(line, at + 1)
        check(index > at, `the card never said "${line}" in order; it said ${JSON.stringify(lines)}`)
        at = index
      }
      await page.click(".de-run-toggle")
      const steps = await until(
        () => page.evaluate(() => [...document.querySelectorAll(".de-run-step")].map((node) => ({ title: node.querySelector(".de-run-step-title")?.getAttribute("title") ?? "", shown: node.querySelector(".de-run-step-title")?.textContent ?? "" }))),
        (list) => list.length >= 6,
        "the open log did not list the replayed steps",
        10000
      )
      const empty = steps.filter((step) => !step.title.trim() || !step.shown.trim())
      check(empty.length === 0, `the log has ${empty.length} empty rows: ${JSON.stringify(steps)}`)
      const titles = steps.map((step) => step.title)
      check(titles.includes("Read src/App.jsx") && titles.includes("Edit src/App.jsx"), `the log does not tell the read from the edit: ${JSON.stringify(titles)}`)
      check(titles.includes("Report the result to DesignLayer"), `the log does not name the MCP call: ${JSON.stringify(titles)}`)
      await settled(sent.changeId)
      return `card: ${lines.join(" → ")}; log: ${titles.join(" | ")}`
    })

    await run("run-resolve", async (page) => {
      await openPage(page)
      await editRadius(page)
      await pinNote(page, "title", "Make the heading bolder")
      await page.keyboard.press("Escape")
      const note = "The heading is already at the heaviest weight."
      runKit.script([replaceRadius(300), { resolve: { resolution: "applied", summary: "Rounded the box; left the heading.", items: [{ number: 2, resolution: "rejected", note }] } }, { say: "Rounded the box; left the heading." }])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      const list = await until(() => rows(page), (now) => now.length === 2 && now.every((row) => ["Done", "Rejected"].includes(row.word)) && new Set(words(now)).size === 2, "the rows did not settle as Done and Rejected", 20000)
      const rejected = list.find((row) => row.word === "Rejected")
      check(rejected.kind === "note" && (rejected.detail ?? "").includes(note), `the rejected row is the ${rejected.kind}, saying "${rejected.detail}"`)
      const change = await settled(sent.changeId)
      check(change.run?.state === "done", `the run ended ${change.run?.state}`)
      const brief = runKit.prompts().at(-1) ?? ""
      check(/designlayer-run/.test(brief), "the prompt does not name the designlayer-run server")
      const card = await runCard(page)
      return `rows ${words(list).join(", ")} (note: "${rejected.detail}"); card ${card?.word}: ${card?.line}`
    })

    await run("run-stop", async (page) => {
      await openPage(page)
      await editRadius(page)
      runKit.script([replaceRadius(60000)])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      await until(() => runCard(page), (card) => card?.word === "Working" && /Editing/.test(card.line), "the card did not show the agent working")
      const before = runKit.prompts().length
      const stop = cardButton(page, "Stop")
      await stop.click()
      const stopping = await until(() => runCard(page), (card) => card?.buttons.includes("Stopping…") || card?.word === "Stopped", "Stop did not say Stopping…", 3000)
      const sawStopping = stopping.buttons.includes("Stopping…")
      await cardSays(page, "Stopped", "the card did not say Stopped after one press", 15000)
      await rowSays(page, "Stopped", "the rows did not say Stopped")
      const change = await settled(sent.changeId)
      check(change.run?.state === "stopped", `the run ended ${change.run?.state}`)
      const toastsAfter = (await toasts(page)).filter((toast) => toast.type === "error")
      check(toastsAfter.length === 0, `a stop the person asked for raised an error toast: ${toastsAfter.map((t) => t.text).join(" | ")}`)
      // The next send carries the stopped rows again, marked as sent before.
      runKit.script([{ say: "Looked at it." }])
      const again = await sendRun(page)
      await until(() => Promise.resolve(runKit.prompts().length), (count) => count > before, "the second send never reached the agent")
      const brief = runKit.prompts().at(-1)
      check(/Sent before/i.test(brief), "the next brief does not carry the stopped row as sent before")
      await settled(again.changeId)
      return `${sawStopping ? "Stopping… then " : ""}Stopped on the card and the row with one press; the next brief says "Sent before"`
    })

    await run("run-permission", async (page) => {
      await openPage(page)
      await editRadius(page)
      const title = "Run npm run lint"
      runKit.script([{ sleep: 2500 }, { ask: { kind: "execute", title }, endOnReject: true }, replaceRadius(300), { say: "Ran the lint and rounded the corners." }])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      // The Design tab in front when the question comes.
      await page.click("#de-tab-design")
      const asking = await until(() => toasts(page), (list) => list.some((toast) => / is asking/.test(toast.text)), "no toast said the agent is waiting while the Design tab was in front", 15000)
      const askToast = asking.find((toast) => / is asking/.test(toast.text)).text
      await page.locator("#designlayer-toaster [data-sonner-toast] button", { hasText: "Show" }).first().click()
      await until(() => page.evaluate(() => document.querySelector("#de-tab-annotations")?.getAttribute("aria-selected")), (value) => value === "true", "Show did not bring the Changes tab forward", 3000)
      const asks = await cardSays(page, "Asking", "the card did not say Asking")
      check(asks.line.includes(title), `the card's question says "${asks.line}"`)
      check(asks.buttons.includes("Allow") && asks.buttons.includes("Deny"), `the card offers ${JSON.stringify(asks.buttons)}`)
      await cardButton(page, "Allow").click()
      await until(() => runCard(page), (card) => card && card.word !== "Asking", "Allow did not move the card on", 5000)
      await until(() => toasts(page), (list) => !list.some((toast) => / is asking/.test(toast.text)), "the waiting toast stayed after the answer", 5000)
      await cardSays(page, "Done", "the card did not say Done after Allow", 15000)
      await rowSays(page, "Done", "the row did not say Done after Allow")
      await settled(sent.changeId)

      // A second run, answered Deny: the fixture's turn ends with no edit.
      src.reset()
      await sleep(800)
      await page.click("#de-tab-annotations")
      const remove = page.locator('.de-ann-item button[aria-label="Remove from list (takes the preview off)"]')
      if (await remove.count()) {
        await page.locator(".de-ann-item").first().hover()
        await remove.first().click()
      }
      await editRadius(page)
      await aimAtAgent(page)
      const second = await sendRun(page)
      await cardSays(page, "Asking", "the second run did not ask", 15000)
      await cardButton(page, "Deny").click()
      const final = await until(() => runCard(page), (card) => card && !["Asking", "Working", "Starting", "Queued"].includes(card.word), "the card did not settle after Deny", 15000)
      const change = await settled(second.changeId)
      // The turn ended with no edit: the run settles the change applied, and
      // the landing check then has the last word on the row.
      const list = await until(() => rows(page), (now) => now.length === 1 && now[0].word !== "Working", "after Deny the row stayed Working", 20000)
      check(final.word === "Done" && /Changed no files/.test(final.line), `after Deny the card says "${final.word}: ${final.line}"`)
      return `toast "${askToast.slice(0, 70)}"; Show → Changes tab; Allow → Done. Deny → card "${final.word}: ${final.line}", run ${change.run?.state}, change ${change.state}, rows ${JSON.stringify(words(list))}${list[0].detail ? ` (${list[0].detail})` : ""}`
    })

    await run("run-undo", async (page) => {
      await openPage(page)
      const original = fs.readFileSync(src.file)
      await editRadius(page)
      runKit.script([replaceRadius(300), { say: "Rounded the corners." }])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      await cardSays(page, "Done", "the card did not say Done", 15000)
      await until(() => runCard(page), (card) => card?.buttons.includes("Undo"), "the done card offers no Undo", 10000)
      await cardButton(page, "Undo").click()
      const armed = await until(() => runCard(page), (card) => card?.buttons.some((b) => /^Undo 1 file\?$/.test(b)), "the first press did not arm Undo (Undo 1 file?)", 3000)
      await cardButton(page, "Undo 1 file?").click()
      const toast = await until(() => toasts(page), (list) => list.some((t) => /Put 1 file back/.test(t.text)), "no toast said Put 1 file back")
      const back = fs.readFileSync(src.file)
      check(Buffer.compare(back, original) === 0, "the source is not byte-identical to before the run")
      const undone = await cardSays(page, "Undone", "the card did not say Undone")
      await rowSays(page, "Undone", "the rows did not say Undone")
      await sleep(1500)
      const style = await styleOf(page, "box", "border-radius")
      // The next send carries the row as new work.
      runKit.script([{ say: "Looked at it." }])
      const before = runKit.prompts().length
      const again = await sendRun(page)
      await until(() => Promise.resolve(runKit.prompts().length), (count) => count > before, "the next send never reached the agent")
      const brief = runKit.prompts().at(-1)
      check(/rounded-\[20px\]/.test(brief), "the next brief does not carry the undone edit")
      check(!/Sent before/i.test(brief), "the next brief marks the undone edit as sent before")
      await settled(again.changeId)
      void armed
      return `"Undo 1 file?" then toast "${toast.find((t) => /Put 1 file back/.test(t.text)).text.slice(0, 80)}"; bytes back; card "${undone.word}: ${undone.line}"; rows Undone; page ${style.computed} (inline ${style.inline || "none"}); next brief carries it as new`
    })

    await run("run-undo-conflict", async (page) => {
      await openPage(page)
      const css = path.join(dir, "src", "app.css")
      const cssBefore = fs.readFileSync(css, "utf8")
      await editRadius(page)
      runKit.script([replaceRadius(300), { replace: "src/app.css", from: ".page {", to: "/* rounded by the run */\n.page {" }, { say: "Rounded the corners." }])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      await cardSays(page, "Done", "the card did not say Done", 15000)
      const done = await until(() => runCard(page), (card) => card?.buttons.includes("Undo"), "the done card offers no Undo", 10000)
      // A person edits one of the two files after the run.
      fs.appendFileSync(css, "\n/* the designer's own line */\n")
      const appAfter = fs.readFileSync(src.file)
      const cssAfter = fs.readFileSync(css)
      await sleep(600)
      await cardButton(page, "Undo").click()
      await cardButton(page, "Undo 2 files?").click()
      const conflict = await until(() => runCard(page), (card) => card?.buttons.includes("Undo the rest"), "the card did not offer Undo the rest", 8000)
      check(conflict.buttons.includes("Cancel"), `the conflict offers ${JSON.stringify(conflict.buttons)}`)
      await cardButton(page, "Cancel").click()
      const after = await until(() => runCard(page), (card) => !card?.buttons.includes("Undo the rest"), "Cancel did not close the offer", 3000)
      check(Buffer.compare(fs.readFileSync(src.file), appAfter) === 0 && Buffer.compare(fs.readFileSync(css), cssAfter) === 0, "Cancel changed a file")
      const list = await rows(page)
      check(list.every((row) => row.word === "Done"), `after Cancel the rows say ${JSON.stringify(words(list))}`)
      fs.writeFileSync(css, cssBefore)
      await settled(sent.changeId)
      return `card "${done.line}" → "${conflict.line}" with ${JSON.stringify(conflict.buttons)}; Cancel → "${after.word}" ${JSON.stringify(after.buttons)}, files untouched, rows Done`
    })

    await run("run-queued", async (page) => {
      await openPage(page)
      await editRadius(page)
      runKit.script([replaceRadius(3000), { say: "Rounded the box." }])
      await aimAtAgent(page)
      const first = await sendRun(page)
      await until(() => runCard(page), (card) => card?.word === "Working", "the first run did not start working")
      runKit.script([{ replace: "src/App.jsx", from: "box rounded-lg", to: "box rounded-3xl", delayMs: 300 }, { say: "Rounded the tile." }])
      await selectApp(page, "tile")
      await typeInto(page, "Corner radius", 24)
      await page.click("#de-tab-annotations")
      await until(() => rows(page), (now) => now.length === 2, "the second edit made no row")
      const second = await sendRun(page)
      const mid = await until(() => rows(page), (now) => now.length === 2 && now.some((row) => row.word === "Sent"), "the second row did not say Sent while queued", 3000)
      const queued = await cardSays(page, "Queued", "the card did not say Queued for the second run", 3000)
      await until(() => rows(page), (now) => now.length === 2 && now.every((row) => row.word === "Done"), "both rows did not finish Done", 30000)
      await settled(first.changeId)
      await settled(second.changeId)
      return `rows ${JSON.stringify(words(mid))} while queued; card "${queued.word}: ${queued.line}"; both Done`
    })

    await run("run-fails", async (page) => {
      await openPage(page)
      await editRadius(page)
      runKit.script([{ say: "Starting." }, { sleep: 1200 }, { exit: 3 }])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      const card = await cardSays(page, "Stopped", "the card did not say Stopped after the agent exited", 20000)
      check(card.line && card.danger, `the stopped card's message is "${card.line}" (danger ${card.danger})`)
      const list = await rowSays(page, "Stopped", "the rows did not say Stopped")
      const error = await until(() => toasts(page), (now) => now.some((t) => t.type === "error"), "no error toast for the failure")
      const change = await settled(sent.changeId)
      // Spec 5.2: a stopped edit's preview comes off, and the page shows what the code gives.
      const style = await until(() => styleOf(page, "box", "border-radius"), (now) => !now.inline, "the preview stayed on the page after the run stopped", 5000)
      check(style.computed === "12px", `after the stop the page gives ${style.computed}, not the code's 12px`)
      return `card "${card.word}: ${card.line}"; row ${list[0].word}${list[0].detail ? `: ${list[0].detail}` : ""}; error toast "${error.find((t) => t.type === "error").text.slice(0, 90)}"; run ${change.run?.state}`
    })

    await run("run-reload", async (page) => {
      await openPage(page)
      await editRadius(page)
      runKit.script([replaceRadius(6000), { say: "Rounded the corners." }])
      await aimAtAgent(page)
      const sent = await sendRun(page)
      await until(() => runCard(page), (card) => card?.word === "Working", "the run did not start working")
      // An edit made after the send: unsent, with its preview on the page.
      await editRadius(page, "tile", 28)
      const before = { rows: words(await rows(page)), card: await runCard(page) }
      check(before.rows.length === 2, `before the reload the list is ${JSON.stringify(before.rows)}`)
      let loads = 0
      page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) loads += 1 })
      // index.html changed: Vite reloads the whole page.
      const html = path.join(dir, "index.html")
      fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace("<title>loop e2e host</title>", "<title>loop e2e host (reloaded)</title>"))
      await until(() => Promise.resolve(loads), (count) => count > 0, "the page did not reload after index.html changed", 10000)
      await booted(page)
      await page.click("#de-tab-annotations")
      // K4: the sent row is back, cannot be sent again, and the poller says Working; the card is back.
      const after = await until(() => rows(page), (list) => list.length === 2 && list.some((row) => row.word === "Working"), "the sent row did not come back as Working after the reload", 10000)
      const card = await until(() => runCard(page), (now) => now?.word === "Working", "the run card did not come back after the reload", 10000)
      // K5: the unsent row is back with its preview, and it is still new work.
      check(after.some((row) => row.word === null), `the unsent row did not come back: ${JSON.stringify(words(after))}`)
      const tile = await until(() => styleOf(page, "tile", "border-radius"), (now) => now.inline === "28px", "the unsent edit's preview was not put back after the reload", 6000)
      check(tile.computed === "28px", `the tile gives ${tile.computed} after the reload, not the 28px preview`)
      const label = await page.locator(".de-ann-actions .de-button--primary").textContent()
      check(label === "Send to agent", `after the reload the primary button says "${label}"; the unsent edit is new work`)
      // The agent's change lands by hot update: the restored row reads the plain value and says Done.
      const change = await settled(sent.changeId)
      const later = await until(() => rows(page), (list) => list.some((row) => row.word === "Done"), "the restored sent row never said Done after the run landed", 15000)
      fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace(" (reloaded)", ""))
      const box = await styleOf(page, "box", "border-radius")
      check(!box.inline && box.computed === "20px", `after the landing the box gives ${box.computed} with inline "${box.inline}"; no preview should be left`)
      return `before ${JSON.stringify(before.rows)}; after the reload ${JSON.stringify(words(after))}, card "${card.word}: ${card.line}", tile preview ${tile.inline}; run ${change.run?.state}, rows ${JSON.stringify(words(later))}`
    })
  }

  /** The two scenarios that change the agent environment; each restarts the stack. */
  async function environments() {
    /** A fresh page on the new stack; nothing is drained, since nothing was sent there. */
    async function openFresh(page) {
      src.reset()
      await page.goto(stack.editor.url)
      await booted(page)
      await page.waitForSelector("#box", { timeout: 15000 })
      await sleep(500)
      await clearNotes(page)
    }

    await run("run-no-agent", async (page) => {
      // No shim, a LaunchAgent PATH, and no login shell to ask.
      await stack.restack({ PATH: SHORT_PATH, SHELL: "/usr/bin/false" })
      const listed = await (await fetch(`${stack.editor.url}__designlayer/agent/agents`)).json()
      // An agent installed in a folder the service always searches (JetSki in
      // /usr/local/bin on this Mac) is found anyway; the page half is then
      // checked against an empty list, which is what a Mac with none answers.
      const stubbed = listed.agents.length > 0
      if (stubbed) await page.route("**/__designlayer/agent/agents", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ agents: [] }) }))
      await openFresh(page)
      await pinNote(page, "title", "Make the heading bolder")
      await page.keyboard.press("Escape")
      await page.click("#de-tab-annotations")
      await sleep(2500)
      const hidden = await page.evaluate(() => {
        const button = [...document.querySelectorAll(".de-ann-actions .de-button--primary")].find((node) => /Send to agent|Nothing new/.test(node.textContent))
        return !button || button.hidden || !button.getClientRects().length
      })
      check(hidden, "Send to agent shows with no agent installed and nothing attached")
      const options = await page.evaluate(() => [...document.querySelectorAll(".de-ann-send-to select option")].map((o) => o.value))
      // With an agent installed: the button shows and its tooltip names it.
      await page.unroute("**/__designlayer/agent/agents")
      await stack.restack({ ...runKit.fakeEnv, SHELL: "/usr/bin/false" })
      await openFresh(page)
      await pinNote(page, "title", "Make the heading bolder")
      await page.keyboard.press("Escape")
      await aimAtAgent(page)
      const button = page.locator(".de-ann-actions .de-button--primary", { hasText: "Send to agent" })
      await button.waitFor({ state: "visible", timeout: 10000 }).catch(() => { throw new Fail("Send to agent is not offered with an agent installed") })
      const tip = await button.getAttribute("title")
      check(/CloudCode/.test(tip ?? ""), `the tooltip says "${tip}"`)
      await clearNotes(page)
      return `server listed ${JSON.stringify(listed.agents.map((a) => a.name))} on the short PATH${stubbed ? " (page checked against [])" : ""}; hidden, options ${JSON.stringify(options)}; with the shim: shown, tooltip "${tip}"`
    })

    await run("run-mac-path", async (page) => {
      // The agent lives only in ~/.local/bin of the process's own HOME.
      const local = path.join(home, ".local", "bin")
      fs.mkdirSync(local, { recursive: true })
      fs.writeFileSync(path.join(local, "cloudcode"), runKit.shim, { mode: 0o755 })
      await stack.restack({ ...runKit.fake, PATH: SHORT_PATH })
      try {
        const listed = await (await fetch(`${stack.editor.url}__designlayer/agent/agents`)).json()
        check(listed.agents.some((a) => a.id === "cloudcode"), `on the short PATH the server lists ${JSON.stringify(listed.agents)}`)
        await openFresh(page)
        await editRadius(page)
        runKit.script([replaceRadius(300), { say: "Rounded the corners." }])
        await aimAtAgent(page)
        const sent = await sendRun(page)
        await cardSays(page, "Done", "the run found on the short PATH did not finish", 20000)
        await rowSays(page, "Done")
        const change = await settled(sent.changeId)
        return `PATH=${SHORT_PATH}: listed ${JSON.stringify(listed.agents.map((a) => a.name))}; run ${change.run?.state}, row Done`
      } finally {
        fs.rmSync(path.join(local, "cloudcode"), { force: true })
      }
    })
  }

  /*
   * `run-landed` with the real agent, started by the editor. Its questions are
   * answered from the card: a call on designlayer-run is allowed, anything
   * else denied, so a real turn cannot reach past the temp project.
   */
  async function real() {
    let runId = null
    const timeline = []
    try {
      await run("run-landed", async (page) => {
        await openPage(page)
        const original = fs.readFileSync(src.file)
        await editRadius(page)
        await aimAtAgent(page, realAgent)
        const sent = await sendRun(page)
        runId = sent.runId
        const t = () => ((Date.now() - sent.pressed) / 1000).toFixed(1)
        let last = ""
        let working = null
        let rowDone = null
        let cardDone = null
        const answered = []
        const deadline = Date.now() + 300_000
        while (Date.now() < deadline) {
          const card = await runCard(page)
          const list = await rows(page)
          const now = `rows ${words(list).join(",")} | card ${card ? `${card.word}${card.line ? `: ${card.line}` : ""}` : "none"}`
          if (now !== last) {
            timeline.push(`${t().padStart(6)} s  ${now}`)
            last = now
          }
          if (!working && list[0]?.word === "Working") working = t()
          if (!rowDone && list[0]?.word === "Done") rowDone = t()
          if (card?.word === "Asking") {
            // A call on designlayer-run, as a bare name or in the card's words.
            const allow = /designlayer-run|resolve_change|get_change|update_change|the result to DesignLayer|the change$|^Report progress$/.test(card.line)
            answered.push(`${allow ? "allowed" : "denied"}: ${card.line}`)
            await cardButton(page, allow ? "Allow" : "Deny").click().catch(() => {})
            await sleep(800)
          }
          if (card && ["Done", "Stopped"].includes(card.word)) {
            cardDone = t()
            break
          }
          await sleep(250)
        }
        check(cardDone, "the real run did not end within 5 minutes")
        await sleep(2000)
        const shownToasts = (await toasts(page)).map((toast) => `${toast.type}: ${toast.text.slice(0, 160)}`)
        const change = await settled(sent.changeId, 30000)
        const log = await runLog(stack.editor, runId)
        const resolvedItself = (log?.steps ?? []).some((step) => /resolve_change|Report the result to DesignLayer/.test(step.title))
        const style = await styleOf(page, "box", "border-radius")
        let undo = "not offered"
        const card = await runCard(page)
        if (card?.buttons.includes("Undo")) {
          await cardButton(page, "Undo").click()
          const armed = await until(() => runCard(page), (now) => now?.buttons.some((b) => /^Undo \d+ files?\?$/.test(b)), "Undo did not arm", 3000)
          await cardButton(page, armed.buttons.find((b) => /^Undo \d+ files?\?$/.test(b))).click()
          await cardSays(page, "Undone", "the card did not say Undone", 10000).catch(() => null)
          undo = Buffer.compare(fs.readFileSync(src.file), original) === 0 ? "bytes restored" : "bytes NOT restored"
        }
        console.log(`       timeline (${realAgent}${stack.hub ? ", hub" : ""}):\n         ${timeline.join("\n         ")}`)
        console.log(`       toasts: ${JSON.stringify(shownToasts)}`)
        console.log(`       permissions: ${JSON.stringify(answered)}`)
        console.log(`       steps: ${JSON.stringify((log?.steps ?? []).map((step) => `${step.status} ${step.title}`)).slice(0, 1500)}`)
        console.log(`       change: ${change.state}; summary: ${JSON.stringify(change.summary ?? null).slice(0, 300)}`)
        timings.push({ scenario: `run-landed (${realAgent}${stack.hub ? ", hub" : ""})`, sendToDone: Math.round(Number(cardDone) * 1000) })
        check(change.run?.state === "done", `the run ended ${change.run?.state}: ${change.run?.message ?? ""}`)
        check(rowDone, `the row never said Done (page ${style.computed})`)
        return `Send→Working ${working ?? "never"} s, row Done ${rowDone} s, card ${card?.word} ${cardDone} s; resolved by the agent: ${resolvedItself ? "yes" : "no (settled by the run)"}; undo: ${undo}`
      }, { record: video })
    } finally {
      if (realAgent === "cloudcode") deleteSessions(dir)
    }
  }

  return { fake, environments, real }
}

/** Deletes the CloudCode sessions whose folder is the temp app, and only those. */
function deleteSessions(dir) {
  // The real home: the sessions live there, and the hub moved this process's HOME.
  const env = { ...process.env, HOME: REAL_HOME }
  const listed = spawnSync("cloudcode", ["session", "list", "--format", "json"], { cwd: dir, encoding: "utf8", env })
  let sessions = []
  try {
    sessions = JSON.parse(listed.stdout || "[]")
  } catch {
    console.log(`       could not read cloudcode session list: ${(listed.stderr || listed.stdout).slice(0, 300)}`)
    return
  }
  for (const session of sessions) {
    if (session.directory !== dir) continue
    const done = spawnSync("cloudcode", ["session", "delete", session.id], { cwd: dir, encoding: "utf8", env })
    console.log(`       deleted CloudCode session ${session.id} (exit ${done.status})`)
  }
}

let exitCode = 1
try {
  exitCode = (await main()) > 0 ? 1 : 0
} catch (error) {
  console.error(error)
} finally {
  if (keep) {
    console.log("\nKept running — Ctrl-C to stop.")
    await new Promise(() => {})
  }
  await cleanup()
}
process.exit(exitCode)
