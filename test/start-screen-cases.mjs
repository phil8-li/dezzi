/**
 * The start screen: the flow that replaces typing a port on the command line.
 *
 * The pieces are a discovery module that reads the machine, a loopback server
 * that carries the choice, and a page. This suite pins the two that have to be
 * correct rather than merely nice, and it pins the contract BETWEEN them —
 * three lanes were written against those names in parallel, so a renamed field
 * is the defect this file exists to catch.
 *
 * What is worth a case:
 *  - discovery degrades instead of throwing. It runs on a machine nobody can
 *    see, where half the directories are TCC-denied and `lsof` may refuse to
 *    name another process's cwd. Every function has to answer anyway;
 *  - the refusals are the safety story. This process writes source files and
 *    proxies whatever it is pointed at, so a non-loopback target, a folder with
 *    no package.json, and a project with no React are all rejected BEFORE the
 *    launch, with a sentence the page can show;
 *  - `ready` means the editor this screen started said its proxy is up, by id;
 *  - the screen outlives every editor it starts. It used to latch shut on the
 *    first press, which is what made the whole command a one-way door: the only
 *    way to design a second app was to kill the process. A second choice being
 *    accepted is the point of the supervisor, so it is pinned here.
 *
 * Usage: node dezzi/test/start-screen-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"

import { JSDOM, VirtualConsole } from "jsdom"

import {
  DEFAULT_SCAN_PORTS,
  describeProject,
  isDesktopAppWrapperCommand,
  isDesktopAppWrapperPage,
  isDesktopAppWrapperProjectPort,
  projectRootForPort,
  projectRootFromCommand,
  projectRootFromPage,
  scanLocalApps,
} from "../runtime/local-apps.mjs"
import { startScreenPage } from "../runtime/start-screen-page.mjs"
// The stylesheet, for the type cases at the foot of this file. It is a separate
// module from the page and imports the built token bundle, so it is read here
// directly rather than scraped back out of the `<style>` the page inlines.
import { startScreenStyle } from "../runtime/start-screen-style.mjs"
import { tokens } from "../dist/tokens.mjs"
import { PREFERRED_START_SCREEN_PORT, createStartScreen } from "../runtime/start-screen.mjs"

/*
 * The whole suite runs under a HOME of its own: a Start remembers the
 * prototype it starts (runtime/prototypes.mjs), and pages and port pairs are
 * written there too, so none of it lands in the real state folder.
 */
const REAL_HOME = process.env.HOME
const SUITE_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-start-home-")))
process.env.HOME = SUITE_HOME

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const temporary = []
function fixture(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dezzi-${prefix}-`)))
  temporary.push(dir)
  return dir
}

/** A project the start screen should accept: package.json, React, a dev script. */
function reactProject(extra = {}) {
  const dir = fixture("project")
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "fixture-app",
      private: true,
      dependencies: { react: "19.0.0" },
      scripts: { dev: "node app.mjs", build: "true" },
      ...extra,
    })
  )
  return dir
}

/** A page server standing in for someone's dev server. */
function pageServer(title, body = "hi") {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" })
    response.end(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`)
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, port: server.address().port, close: () => server.close() })
    )
  })
}

async function freePort() {
  const { server, port } = await pageServer("gone")
  await new Promise((resolve) => server.close(resolve))
  return port
}

const json = async (url, init) => {
  const response = await fetch(url, init)
  return { status: response.status, body: await response.json().catch(() => null) }
}

console.log("\nDiscovery")

await check("the scan list covers the ports a local app is actually on", () => {
  assert.ok(Array.isArray(DEFAULT_SCAN_PORTS))
  assert.ok(DEFAULT_SCAN_PORTS.includes(3000), "Next's default")
  assert.ok(DEFAULT_SCAN_PORTS.includes(5173), "Vite's default")
  assert.ok(DEFAULT_SCAN_PORTS.every((port) => Number.isInteger(port)))
})

await check("a running app is found, and named by its own <title>", async () => {
  const app = await pageServer("Host App")
  try {
    const apps = await scanLocalApps({ ports: [app.port] })
    assert.equal(apps.length, 1)
    assert.equal(apps[0].port, app.port)
    assert.equal(apps[0].title, "Host App")
    assert.match(apps[0].url, new RegExp(`:${app.port}$`))
    // Present on every hit, even when the machine will not say.
    assert.ok("projectRoot" in apps[0] && "packageName" in apps[0])
  } finally {
    app.close()
  }
})

await check("a port nobody is on is not an error", async () => {
  assert.deepEqual(await scanLocalApps({ ports: [await freePort()] }), [])
})

/*
 * The folder an app row carries. `lsof -d cwd` is the direct answer and a
 * managed Mac refuses it for the user's own dev servers, which left every row
 * with no folder and made the person type out a path the machine already knew.
 * A dev server writes absolute paths into its own page, so the page is the way
 * around a permission the process cannot get.
 */
await check("a dev server that names itself in its page needs no permission", () => {
  const root = reactProject()
  fs.mkdirSync(path.join(root, ".next"), { recursive: true })
  const trace = `at Layout (${root}/.next/dev/server/chunks/ssr/app_page_tsx.js:35:28)`
  assert.equal(projectRootFromPage(`<script>x=${JSON.stringify(trace)}</script>`), root)
})

await check("a path with spaces in it survives the page and the URL alike", () => {
  const root = path.join(fixture("Client Projects Local"), "host app")
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "host-app" }))
  assert.equal(projectRootFromPage(`at Boot (${root}/.next/dev/server/x.js:1:1)`), root)
  // The same path also arrives percent-encoded, inside a file:// URL.
  const encoded = root.split("/").map(encodeURIComponent).join("/")
  assert.equal(projectRootFromPage(`"file://${encoded}/.next/dev/server/x.js"`), root)
})

await check("a path in a page that leads nowhere is not a project folder", () => {
  assert.equal(projectRootFromPage("<html>nothing here</html>"), null)
  assert.equal(projectRootFromPage("at X (/no/such/place/.next/dev/server/x.js:1:1)"), null)
  assert.equal(projectRootFromPage("at X (relative/.next/dev/x.js:1:1)"), null)
})

await check("the folder reaches the app row the page came from", async () => {
  const root = reactProject()
  fs.mkdirSync(path.join(root, ".next"), { recursive: true })
  // Past where a title lives, so the read has to keep going to find it.
  const app = await pageServer("Host App", `${"<p>filler</p>".repeat(1200)}
    <script>window.__t = "at Layout (${root}/.next/dev/server/chunks/ssr/page.js:1:1)"</script>`)
  try {
    const [found] = await scanLocalApps({ ports: [app.port] })
    assert.equal(found.projectRoot, root)
    assert.equal(found.packageName, "fixture-app")
  } finally {
    app.close()
  }
})

await check("the cwd probe answers, or answers null — it never throws", async () => {
  const app = await pageServer("probe")
  try {
    const root = await projectRootForPort(app.port)
    assert.ok(root === null || typeof root === "string")
  } finally {
    app.close()
  }
})

/** A page server in its own process, started in `cwd`, as a dev server is. */
async function childServer(cwd, title) {
  const { spawn } = await import("node:child_process")
  const source = `const s = require("node:http").createServer((q, r) => {
    r.writeHead(200, { "content-type": "text/html" }); r.end("<title>${title}</title>")
  }); s.listen(0, "127.0.0.1", () => console.log(s.address().port))`
  const child = spawn(process.execPath, ["-e", source], { cwd, stdio: ["ignore", "pipe", "inherit"] })
  const port = await new Promise((resolve) => child.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))))
  return { port, pid: child.pid, close: () => child.kill() }
}

/*
 * A dev server can be on any port. One pinned to 3041 was running, answering,
 * and absent from both the start screen and the editor's chooser, because the
 * scan only probed a fixed list. Ports off that list count when the process on
 * them runs from a project the editor can open, and never when it is the
 * editor's own.
 */
await check("an app on a port off the fixed list is found by its project", async () => {
  const react = await childServer(reactProject(), "Pinned Port App")
  const plain = await childServer(fixture("not-a-project"), "Some Desktop Helper")
  try {
    if ((await projectRootForPort(react.port)) === null) {
      console.log("       skip (this machine will not name another process's folder)")
      return
    }
    const found = await scanLocalApps({ ports: [], discover: { pids: [], ports: [] } })
    const row = found.find((app) => app.port === react.port)
    assert.ok(row, "the app on an unlisted port is missing")
    assert.equal(row.title, "Pinned Port App")
    assert.equal(row.packageName, "fixture-app")
    assert.ok(!found.some((app) => app.port === plain.port), "a server outside any React project was listed")

    // The editor's own processes run from the project they edit; they are not apps.
    const byPid = await scanLocalApps({ ports: [], discover: { pids: [react.pid], ports: [] } })
    assert.ok(!byPid.some((app) => app.port === react.port), "an excluded pid was listed")
    const byPort = await scanLocalApps({ ports: [react.port], discover: { pids: [], ports: [react.port] } })
    assert.ok(!byPort.some((app) => app.port === react.port), "an excluded port was listed")

    // Without `discover`, the fixed list is all there is.
    assert.deepEqual(await scanLocalApps({ ports: [] }), [])
  } finally {
    react.close()
    plain.close()
  }
})

/*
 * Newer macOS releases withhold the kernel TCP socket list from unprivileged
 * callers: `netstat -anv -p tcp` exits 0 with zero socket rows, and older
 * releases print `LISTEN` rows with no `name:pid` field. Neither is an empty
 * machine — both mean `netstat` could not say, so `lsof` takes over.
 */
await check("discovery falls back to lsof when netstat exits cleanly with no listener pids", async () => {
  const react = await childServer(reactProject(), "Unlisted Prototype")
  try {
    if ((await projectRootForPort(react.port)) === null) {
      console.log("       skip (this machine will not name another process's folder)")
      return
    }
    const emptyTcp = () => Promise.resolve("Active Multipath Internet connections\nProto/ID  Flags      Local Address          Foreign Address        (state)\n")
    const pidlessTcp = () => Promise.resolve(`tcp4  0  0  127.0.0.1.${react.port}  *.*  LISTEN\n`)
    for (const netstat of [emptyTcp, pidlessTcp]) {
      const found = await scanLocalApps({ ports: [], discover: { pids: [], ports: [] }, netstat })
      const row = found.find((app) => app.port === react.port)
      assert.ok(row, "the unlisted prototype was missed when netstat named no pids")
      assert.equal(row.title, "Unlisted Prototype")
    }
  } finally {
    react.close()
  }
})

await check("discovery and port folder lookup still find lsof when PATH omits /usr/sbin", async () => {
  const dir = fs.realpathSync(reactProject())
  const react = await childServer(dir, "Missing Sbin Prototype")
  const prevPath = process.env.PATH
  try {
    if ((await projectRootForPort(react.port)) === null) {
      console.log("       skip (this machine will not name another process's folder)")
      return
    }
    process.env.PATH = (prevPath ?? "")
      .split(path.delimiter)
      .filter((entry) => entry !== "/usr/sbin" && entry !== "/sbin")
      .join(path.delimiter)
    const root = await projectRootForPort(react.port)
    assert.equal(root, dir)
    const found = await scanLocalApps({ ports: [], discover: { pids: [], ports: [] }, netstat: () => Promise.resolve(null) })
    const row = found.find((app) => app.port === react.port)
    assert.ok(row, "the unlisted prototype was missed when PATH omitted /usr/sbin")
    assert.equal(row.projectRoot, dir)
  } finally {
    if (prevPath === undefined) delete process.env.PATH
    else process.env.PATH = prevPath
    react.close()
  }
})

await check("a dev server started from outside its project folder is still found from its command line", async () => {
  const { spawn } = await import("node:child_process")
  const dir = fs.realpathSync(reactProject({ name: "spaced-cmd-app" }))
  const spacedParent = fs.realpathSync(fixture("spaced cmd"))
  const spacedDir = path.join(spacedParent, "my app")
  fs.cpSync(dir, spacedDir, { recursive: true })
  const binDir = path.join(spacedDir, "node_modules", ".bin")
  fs.mkdirSync(binDir, { recursive: true })
  const binScript = path.join(binDir, "dev-server.cjs")
  fs.writeFileSync(
    binScript,
    `const s = require("node:http").createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<title>Outside Cwd App</title>") }); s.listen(0, "127.0.0.1", () => console.log(s.address().port))\n`
  )
  assert.equal(projectRootFromCommand(`/opt/homebrew/bin/node ${binScript} --port 3056`), spacedDir)
  assert.equal(projectRootFromCommand("/Applications/SomeApp.app/Contents/MacOS/SomeApp"), null)

  // Spawn from a non-project folder so `lsof -d cwd` yields nothing and `ps` takes over.
  const child = spawn(process.execPath, [binScript], { cwd: fixture("outside-cwd"), stdio: ["ignore", "pipe", "inherit"] })
  const port = await new Promise((resolve) => child.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))))
  try {
    const root = await projectRootForPort(port)
    assert.equal(root, spacedDir)
    const found = await scanLocalApps({ ports: [], discover: { pids: [], ports: [] }, netstat: () => Promise.resolve(null) })
    const row = found.find((app) => app.port === port)
    assert.ok(row, "dev server started from outside its project folder was missed")
    assert.equal(row.projectRoot, spacedDir)
  } finally {
    child.kill()
  }
})

await check("a project describes itself completely", () => {
  const dir = reactProject()
  fs.writeFileSync(path.join(dir, "next.config.mjs"), "export default {}\n")
  const project = describeProject(dir)
  assert.equal(project.exists, true)
  assert.equal(project.isDirectory, true)
  assert.equal(project.hasPackageJson, true)
  assert.equal(project.packageName, "fixture-app")
  assert.equal(project.hasReact, true)
  assert.ok(project.devScripts.includes("dev"))
  assert.equal(project.framework, "nextjs")
  assert.equal(project.hostFramework, "react")
})

await check("a directory that is not there still answers every field", () => {
  const project = describeProject(path.join(os.tmpdir(), "dezzi-does-not-exist"))
  for (const key of [
    "path",
    "name",
    "exists",
    "isDirectory",
    "hasPackageJson",
    "packageName",
    "hasReact",
    "devScripts",
    "framework",
    "hostFramework",
  ]) {
    assert.ok(key in project, `missing ${key}`)
  }
  assert.equal(project.exists, false)
  assert.deepEqual(project.devScripts, [])
})

console.log("\nThe screen")

const app = await pageServer("Host App")
const project = reactProject()
const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })

await check("it binds on loopback and serves one page", async () => {
  assert.match(screen.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const response = await fetch(`${screen.url}/`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type") ?? "", /text\/html/)
  const html = await response.text()
  assert.match(html.slice(0, 200).toLowerCase(), /<!doctype html/)
  // The two ways in, both on the page: type the address, paste the folder.
  assert.match(html, /<input id="url"/)
  assert.match(html, /<input id="folder-path"/)
})

await check("it reports what is running", async () => {
  const { status, body } = await json(`${screen.url}/api/apps`)
  assert.equal(status, 200)
  assert.ok(Array.isArray(body.apps))
})

await check("an app already being edited on an unlisted port is listed even when its folder cannot be discovered", async () => {
  // Runs in a child outside any React project, so `discover` never picks it up
  // from `lsof` — the same position a prototype is in when macOS refuses `-d cwd`.
  const custom = await childServer(fixture("not-a-project"), "Custom Port Prototype")
  const dir = reactProject({ name: "custom-port-proto" })
  const isolated = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    const started = await json(`${isolated.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: isolated.url },
      body: JSON.stringify({ url: `http://127.0.0.1:${custom.port}`, projectRoot: dir }),
    })
    assert.equal(started.status, 200)
    await isolated.nextChoice()
    isolated.reportReady("http://127.0.0.1:4998", null, started.body.id)

    const { status, body } = await json(`${isolated.url}/api/apps`)
    assert.equal(status, 200)
    const row = body.apps.find((entry) => entry.port === custom.port)
    assert.ok(row, "running prototype with an active editor was omitted from /api/apps")
    assert.equal(row.projectRoot, dir)
    assert.equal(row.packageName, "custom-port-proto")
    assert.deepEqual(row.editor, { id: started.body.id, url: "http://localhost:4998" })
  } finally {
    isolated.close()
    custom.close()
  }
})

await check("a row and its editor carry the name the Mac app's tabs gave that folder and port", async () => {
  const custom = await childServer(fixture("not-a-project"), "Named Prototype")
  const dir = reactProject({ name: "named-proto" })
  const named = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    deskNames: () => ({ [`${dir}|${custom.port}`]: "Proto · main", [`${dir}|1`]: "Another port" }),
  })
  try {
    const started = await json(`${named.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: named.url },
      body: JSON.stringify({ url: `http://127.0.0.1:${custom.port}`, projectRoot: dir }),
    })
    assert.equal(started.status, 200)
    await named.nextChoice()
    named.reportReady("http://127.0.0.1:4997", null, started.body.id)

    const { body } = await json(`${named.url}/api/apps`)
    const row = body.apps.find((entry) => entry.port === custom.port)
    assert.equal(row.givenName, "Proto · main")
    // Keyed by folder AND port: the same folder on another port is another app.
    assert.ok(body.apps.filter((entry) => entry !== row).every((entry) => entry.givenName === null))
    const status = await json(`${named.url}/api/status`)
    const editor = status.body.editors.find((entry) => entry.id === started.body.id)
    assert.equal(editor.givenName, "Proto · main")
  } finally {
    named.close()
    custom.close()
  }
})

await check("it describes a folder", async () => {
  const { status, body } = await json(
    `${screen.url}/api/project?path=${encodeURIComponent(project)}`
  )
  assert.equal(status, 200)
  assert.equal(body.project.hasReact, true)
})

await check("a relative path is refused", async () => {
  const { status } = await json(`${screen.url}/api/project?path=..`)
  assert.equal(status, 400)
})

// A path is pasted into a text field here, and every other place a path is
// written on this machine — the shell, Finder's Copy as Pathname — writes `~`.
await check("a pasted ~ is the home directory, not a relative path", async () => {
  const { status, body } = await json(`${screen.url}/api/project?path=${encodeURIComponent("~")}`)
  assert.equal(status, 200)
  assert.equal(body.project.path, os.homedir())
  assert.equal(body.project.isDirectory, true)
})

// Dragging a folder onto a terminal is the most direct way to get a path out of
// the Finder, and it writes the shell's escaping along with it.
await check("a path pasted with shell escaping still finds the folder", async () => {
  const dir = fixture("with space")
  const spaced = path.join(dir, "Client Projects Local")
  fs.mkdirSync(spaced)
  const escaped = spaced.replace(/ /g, "\\ ")

  const { status, body } = await json(`${screen.url}/api/project?path=${encodeURIComponent(escaped)}`)
  assert.equal(status, 200)
  assert.equal(body.project.path, spaced)
  assert.equal(body.project.isDirectory, true)
})

await check("a folder whose name really has a backslash is not unescaped away", async () => {
  const dir = fixture("backslash")
  const odd = path.join(dir, "a\\ b")
  fs.mkdirSync(odd)
  const { body } = await json(`${screen.url}/api/project?path=${encodeURIComponent(odd)}`)
  assert.equal(body.project.path, odd)
  assert.equal(body.project.isDirectory, true)
})

const start = (payload) =>
  json(`${screen.url}/api/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })

await check("a target that is not local is refused, in a sentence", async () => {
  const { status, body } = await start({
    url: "https://example.com",
    projectRoot: project,
    devScript: null,
  })
  assert.equal(status, 400)
  assert.match(body.error, /local|loopback|localhost/i)
})

await check("scheme-less loopback addresses work for app-folder and start, while non-loopback stays refused", async () => {
  const { status: folderStatus, body: folderBody } = await json(
    `${screen.url}/api/app-folder?url=${encodeURIComponent(`localhost:${app.port}/dashboard`)}`
  )
  assert.equal(folderStatus, 200)
  assert.equal(folderBody.running, true)

  for (const bad of ["localhost.evil.com:3000", "localhost:3000@evil.com", "ftp://localhost:3000"]) {
    const { status } = await json(`${screen.url}/api/app-folder?url=${encodeURIComponent(bad)}`)
    assert.equal(status, 400, `${bad} should be refused`)
  }
})

await check("GET /api/app-folder falls back to projectRootForPort when the cached scan listed that port without a folder", async () => {
  const dir = fs.realpathSync(reactProject())
  const react = await childServer(dir, "Null Root Row")
  const isolated = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    scan: async () => [{ port: react.port, url: `http://127.0.0.1:${react.port}`, title: "Null Root Row", projectRoot: null, packageName: null }],
  })
  try {
    if ((await projectRootForPort(react.port)) === null) {
      console.log("       skip (this machine will not name another process's folder)")
      return
    }
    const { status, body } = await json(`${isolated.url}/api/app-folder?url=${encodeURIComponent(`http://localhost:${react.port}/`)}`)
    assert.equal(status, 200)
    assert.equal(body.running, true)
    assert.equal(body.project?.path, dir)
  } finally {
    isolated.close()
    react.close()
  }
})

await check("POST /api/start resolves a running app's folder from its address alone when projectRoot is omitted", async () => {
  const dir = fs.realpathSync(reactProject())
  const react = await childServer(dir, "Address Only App")
  const isolated = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    if ((await projectRootForPort(react.port)) === null) {
      console.log("       skip (this machine will not name another process's folder)")
      return
    }
    const next = isolated.nextChoice()
    const { status, body } = await json(`${isolated.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `localhost:${react.port}/` }),
    })
    assert.equal(status, 200, body?.error)
    assert.equal(body.ok, true)
    const choice = await next
    assert.equal(choice.appPort, react.port)
    assert.equal(choice.projectRoot, dir)
  } finally {
    isolated.close()
    react.close()
  }
})

await check("a folder with no package.json is refused", async () => {
  const { status, body } = await start({
    url: `http://127.0.0.1:${app.port}`,
    projectRoot: fixture("empty"),
    devScript: null,
  })
  assert.equal(status, 400)
  assert.match(body.error, /package\.json/i)
})

await check("a project without React is refused before the launch, not after", async () => {
  const dir = fixture("plain")
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "plain" }))
  const { status, body } = await start({
    url: `http://127.0.0.1:${app.port}`,
    projectRoot: dir,
    devScript: null,
  })
  assert.equal(status, 400)
  assert.match(body.error, /react/i)
})

await check("a dev script the project does not have is refused", async () => {
  const { status, body } = await start({
    url: `http://127.0.0.1:${app.port}`,
    projectRoot: project,
    devScript: "nope",
  })
  assert.equal(status, 400)
  assert.match(body.error, /nope|script/i)
})

await check("an off-origin page cannot reach it", async () => {
  const { status } = await json(`${screen.url}/api/apps`, {
    headers: { origin: "https://evil.example" },
  })
  assert.ok(status >= 400, `expected a refusal, got ${status}`)
})

await check("an unknown path is a 404", async () => {
  const response = await fetch(`${screen.url}/nope`)
  assert.equal(response.status, 404)
})

// The native folder panel that used to answer here was dropped: a typed path is
// the only way to name a project folder now. A route removed by halves is the
// failure worth pinning — a 405 would mean some method is still registered on
// the path, and no answer at all would mean a page still calling it hangs
// instead of saying so.
await check("the folder panel's route is gone, not merely unanswered", async () => {
  const { status, body } = await json(`${screen.url}/api/browse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ startIn: os.homedir() }),
  })
  assert.equal(status, 404)
  assert.match(body.error, /no start screen route/i)
  // And nothing on the page asks for it.
  assert.doesNotMatch(startScreenPage(), /api\/browse/)
})

await check("status stays false until the editor says it is up", async () => {
  const { body } = await json(`${screen.url}/api/status`)
  assert.equal(body.ready, false)
})

/*
 * The endpoint file was never the fact — only a way of carrying it, and one
 * that fails whenever the project folder refuses to be written to. When it
 * did, the proxy was up, the page was still polling, and "Starting the
 * editor…" stayed on screen forever. The supervisor says it in memory, by id.
 */
await check("the proxy being up is not a file the project folder has to accept", async () => {
  const deaf = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    assert.equal((await json(`${deaf.url}/api/status`)).body.ready, false)
    const { body: started } = await json(`${deaf.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${app.port}`, projectRoot: project, devScript: null }),
    })
    deaf.reportReady("http://localhost:4344", null, started.id)
    const { body } = await json(`${deaf.url}/api/status`)
    assert.equal(body.ready, true)
    assert.equal(body.url, "http://localhost:4344")
  } finally {
    deaf.close()
  }
})

await check("a valid choice reaches the supervisor's queue", async () => {
  const response = await start({
    url: `http://127.0.0.1:${app.port}`,
    projectRoot: project,
    devScript: "dev",
  })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)

  const choice = await Promise.race([
    screen.nextChoice(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("the choice never arrived")), 2000)),
  ])
  assert.equal(choice.appPort, app.port)
  assert.equal(choice.projectRoot, project)
  assert.equal(choice.devScript, "dev")
  assert.match(choice.appUrl, new RegExp(`:${app.port}$`))
  // The supervisor names the running editor on the page, and this is where the
  // name comes from — the manifest it just read to validate the folder.
  assert.equal(choice.packageName, "fixture-app")
})

// The press before this one is still on its way up, and the supervisor has not
// spawned anything yet. Acting on a second would kill a child the first is
// waiting on, so it is refused — and refused in words, on the screen.
// One app, one editor: a second press for the app that is already starting is
// that same editor, not a refusal and not a second process.
await check("a second press before the editor answers is the same press", async () => {
  const { status, body } = await start({
    url: `http://127.0.0.1:${app.port}`,
    projectRoot: project,
    devScript: "dev",
  })
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.existing, true)
  assert.equal(body.replaced, null)
  assert.equal(typeof body.id, "string")
})

screen.close()

console.log("\nSwitching apps")

/*
 * The whole point of the supervisor. Before it, `/api/start` latched shut on
 * the first press for the life of the process: the page bounced to the editor
 * forever, and designing a second app meant Ctrl+C and starting over.
 */
await check("a second choice is accepted once the first editor is up", async () => {
  const second = await pageServer("Second")
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  const press = (port) =>
    json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${port}`, projectRoot: project, devScript: null }),
    })
  try {
    const first = screen.nextChoice()
    assert.equal((await press(app.port)).status, 200)
    const firstChoice = await first
    assert.equal(firstChoice.appPort, app.port)

    // The supervisor's loop: ask again the moment the child is spawned, then
    // report the URL it answered with.
    const next = screen.nextChoice()
    screen.reportReady("http://127.0.0.1:3456", {
      appUrl: `http://127.0.0.1:${app.port}`,
      projectRoot: project,
      packageName: "fixture-app",
    }, firstChoice.id)

    assert.equal((await press(second.port)).status, 200)
    const choice = await Promise.race([
      next,
      new Promise((_, reject) => setTimeout(() => reject(new Error("the second choice never arrived")), 2000)),
    ])
    assert.equal(choice.appPort, second.port)
  } finally {
    screen.close()
    second.close()
  }
})

/*
 * A switch usually lands the new proxy on the very port the old one had, so a
 * page that kept the old URL and waited for it to change would follow the
 * corpse. Accepting a choice is what clears the old editor from the answer.
 */
// The top-level answer is about the newest choice, so a page waiting on it
// waits for the editor it asked for; every running editor is in `editors`.
await check("status says what is being edited, and answers for the newest choice", async () => {
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    const idle = (await json(`${screen.url}/api/status`)).body
    assert.deepEqual(idle, { ready: false, editing: null, stopped: null, editors: [] })

    const second = await pageServer("Second")
    const first = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${second.port}`, projectRoot: project, devScript: null }),
    })
    second.close()
    screen.reportReady("http://127.0.0.1:3456", {
      appUrl: `http://127.0.0.1:${second.port}`,
      projectRoot: project,
      packageName: "fixture-app",
    }, first.body.id)
    const running = (await json(`${screen.url}/api/status`)).body
    assert.equal(running.ready, true)
    assert.equal(running.url, "http://localhost:3456")
    assert.equal(running.editing.appUrl, `http://127.0.0.1:${second.port}`)
    assert.equal(running.editing.packageName, "fixture-app")
    assert.equal(running.editing.projectRoot, project)
    assert.equal(running.stopped, null)
    assert.equal(running.editors.length, 1)

    screen.nextChoice()
    const accepted = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${app.port}`, projectRoot: project, devScript: null }),
    })
    assert.equal(accepted.status, 200)
    const switching = (await json(`${screen.url}/api/status`)).body
    assert.equal(switching.ready, false)
    assert.equal(switching.editing, null)
  } finally {
    screen.close()
  }
})

// A child that dies on its own must not be a dead terminal. The screen is still
// up, so it is where the explanation goes and where the next attempt starts.
await check("an editor that stops clears readiness and leaves a sentence behind", async () => {
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    const { body: started } = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${app.port}`, projectRoot: project, devScript: null }),
    })
    await screen.nextChoice()
    screen.reportReady("http://127.0.0.1:3456", {
      appUrl: `http://127.0.0.1:${app.port}`,
      projectRoot: project,
      packageName: "fixture-app",
    }, started.id)
    screen.reportStopped("The editor for fixture-app stopped with code 1.", started.id)
    const { body } = await json(`${screen.url}/api/status`)
    assert.equal(body.ready, false)
    assert.equal(body.url, undefined)
    assert.equal(body.editing, null)
    assert.match(body.stopped, /stopped with code 1/)

    // And the screen is a chooser again: the round the stopped child closed is
    // open, so the next press is accepted rather than refused as a double.
    const next = screen.nextChoice()
    const { status } = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${app.port}`, projectRoot: project, devScript: null }),
    })
    assert.equal(status, 200)
    assert.equal((await next).appPort, app.port)
  } finally {
    screen.close()
  }
})

/*
 * The URL has to be one the user can come back to, all session, without reading
 * it off a terminal — so it is a port next to the proxy's rather than whatever
 * the OS handed out. Preferred, though: something else on 3455 moves the screen
 * aside instead of stopping the command.
 *
 * The squatter below plays that "something else". On a machine where the port
 * is ALREADY spoken for — a corporate SSH agent parked on it is a real case —
 * the bind fails, and this used to take the suite down with EADDRINUSE while
 * testing the one behavior that was working perfectly. So a failed bind is now
 * read as what it is: the contended case, already set up for us. The half that
 * needs the port free cannot run there, and says so instead of failing.
 */
await check("the screen prefers one port, and steps aside when it is taken", async () => {
  // 3455 is the default, and it is not this suite's to bind: the person's own
  // start screen holds it while the suite runs. The behavior is the same for
  // any preferred port, so the OS hands one out for the test.
  assert.equal(PREFERRED_START_SCREEN_PORT, 3455)
  const preferredPort = await freePort()
  const squatter = http.createServer()
  await new Promise((resolve) => squatter.listen(preferredPort, "127.0.0.1", resolve))
  try {
    const moved = await createStartScreen({ host: "127.0.0.1", preferredPort, log: () => {} })
    const movedPort = Number(new URL(moved.url).port)
    moved.close()
    assert.notEqual(movedPort, preferredPort)
    assert.ok(movedPort > 0)
  } finally {
    await new Promise((resolve) => squatter.close(resolve))
  }

  const preferred = await createStartScreen({ host: "127.0.0.1", preferredPort, log: () => {} })
  const port = Number(new URL(preferred.url).port)
  preferred.close()
  assert.equal(port, preferredPort)

  // A port asked for by name is refused when taken, not moved.
  const named = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  const taken = Number(new URL(named.url).port)
  await assert.rejects(createStartScreen({ host: "127.0.0.1", port: taken, preferredPort, log: () => {} }), /EADDRINUSE/)
  named.close()
})

console.log("\nWhat an app is called")

/*
 * Copies of one template share a package name and a page title, so four
 * prototypes all had one name in the editor, on the card, in the Mac app's
 * tabs and in the terminal. Every surface names an app by its folder now.
 */
await check("an app is named by its folder, everywhere", async () => {
  const { appName } = await import("../runtime/app-name.mjs")
  assert.equal(appName({ projectRoot: "/work/pinned copy", packageName: "studio" }), "pinned copy")
  assert.equal(appName({ projectRoot: null, packageName: "studio" }), "studio")
  assert.equal(appName({}), null)

  const { browserPrelude, resolveConfig } = await import("../config.mjs")
  const dir = reactProject({ name: "studio" })
  const prelude = browserPrelude(resolveConfig({ projectRoot: dir }), { proxyPort: 4567, appPort: 3041 })
  const payload = JSON.parse(prelude.slice(prelude.indexOf("=") + 1, prelude.indexOf(";window.") > 0 ? prelude.indexOf(";window.") : prelude.lastIndexOf(";")))
  assert.equal(payload.app.name, path.basename(dir), "the editor's own chooser named the package")
  assert.equal(payload.app.givenName, null, "a tab nobody renamed gave the editor a name")
})

/*
 * A tab renamed in the Mac app names the app in the editor too. The prelude
 * carries the tab name beside the folder; the folder stays `name`, because it
 * is what the editor tells the desk it shows.
 */
await check("the editor is handed the tab's name beside its folder name, looked up by folder and port", async () => {
  const { givenAppName } = await import("../runtime/app-name.mjs")
  const names = { "/work/acc/ui|3052": "  ACC · eval redesign ", "/work/acc/ui|3053": "   " }
  assert.equal(givenAppName(names, "/work/acc/ui", 3052), "ACC · eval redesign")
  assert.equal(givenAppName(names, "/work/acc/ui", 3053), null, "a blank name named the app")
  assert.equal(givenAppName(names, "/work/acc/ui", 3054), null, "another port of the folder took the name")
  assert.equal(givenAppName(names, "/work/acc/ui", null), null)
  assert.equal(givenAppName(names, null, 3052), null)

  const { browserPrelude, resolveConfig } = await import("../config.mjs")
  const dir = reactProject({ name: "studio" })
  const read = (runtime) => {
    const prelude = browserPrelude(resolveConfig({ projectRoot: dir }), runtime)
    return JSON.parse(prelude.slice(prelude.indexOf("=") + 1, prelude.indexOf(";window.") > 0 ? prelude.indexOf(";window.") : prelude.lastIndexOf(";"))).app
  }
  let given = "Studio · main"
  // The launcher's runtime reads it per request, as a getter.
  const runtime = { proxyPort: 4567, appPort: 3041, get givenName() { return given } }
  // `project` and `formerUrls` file notes by the project folder (src/core/app-scope.ts); the
  // names are what this case is about.
  const { project, formerUrls, ...names2 } = read(runtime)
  assert.deepEqual(names2, { url: "http://127.0.0.1:3041", name: path.basename(dir), givenName: "Studio · main" })
  assert.match(project, /^project-[0-9a-f]{16}$/, "the page was not told which project it shows")
  assert.ok(!JSON.stringify(read(runtime)).includes(dir), "the page was told the project's path")
  assert.deepEqual(formerUrls, ["http://127.0.0.1:3041"])
  given = "Studio · checkout"
  assert.equal(read(runtime).givenName, "Studio · checkout", "a rename waited for the editor to restart")
})

await check("the card names the app being edited by its folder, and the pick is the app not open yet", async () => {
  const dom = new JSDOM(startScreenPage(), { runScripts: "outside-only", url: "http://127.0.0.1:3455/" })
  const editor = {
    id: "e1",
    state: "ready",
    name: "pinned",
    appUrl: "http://127.0.0.1:3041",
    appPort: 3041,
    projectRoot: "/work/pinned",
    packageName: "studio",
    url: "http://localhost:3456/#/home",
  }
  dom.window.fetch = async (target) => {
    const url = new URL(target, "http://127.0.0.1:3455")
    const body =
      url.pathname === "/api/status"
        ? { ready: true, url: editor.url, editing: editor, stopped: null, editors: [editor] }
        : url.pathname === "/api/apps"
          ? {
              apps: [
                { port: 3000, url: "http://127.0.0.1:3000", title: "Studio", projectRoot: "/work/vision", packageName: "studio", editor: null },
                { port: 3041, url: "http://127.0.0.1:3041", title: "Studio", projectRoot: "/work/pinned", packageName: "studio", editor: { id: "e1", url: editor.url } },
              ],
            }
          : { project: { path: url.searchParams.get("path"), name: path.basename(url.searchParams.get("path")), exists: true, isDirectory: true, hasPackageJson: true, packageName: "studio", hasReact: true, devScripts: ["dev"], framework: "vite", hostFramework: "react" } }
    return { ok: true, status: 200, json: async () => body }
  }
  try {
    dom.window.eval(/<script type="module">([\s\S]*)<\/script>/.exec(startScreenPage())[1])
    await new Promise((resolve) => setTimeout(resolve, 50))
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("current-name").textContent, "Continue editing pinned?")
    // Behind "Open another app", the already-open editor is deduplicated out of
    // the list so only the app not being edited yet shows and is picked.
    assert.deepEqual([...$("apps").children].map((item) => item.dataset.port), ["3000"])
    assert.equal($("apps").querySelector('[aria-checked="true"]').dataset.port, "3000")
    assert.equal($("apps-note").textContent, "")
  } finally {
    dom.window.close()
  }
})

// The review's picture: the row said "Checkout · cart flow" after a rename on
// Home, and the line under the list still said "Picked checkout-redesign for
// you." Both now read the one label.
await check("a rename on Home repaints the 'Picked … for you.' line with the new name", async () => {
  const dom = new JSDOM(startScreenPage(), { runScripts: "outside-only", url: "http://localhost:3455/" })
  // Inside the Mac app's Home tab, where Rename app… is offered.
  dom.window.name = "dezzi-desk:home"
  Object.defineProperty(dom.window.location, "ancestorOrigins", { value: ["http://localhost:3454"] })
  dom.window.fetch = async (target) => {
    const url = new URL(target, "http://localhost:3455")
    const body =
      url.pathname === "/api/status"
        ? { ready: false, editing: null, stopped: null, editors: [] }
        : url.pathname === "/api/apps"
          ? {
              apps: [
                { port: 3000, url: "http://127.0.0.1:3000", title: "Studio", projectRoot: "/work/checkout-redesign", key: "/work/checkout-redesign|3000", packageName: "studio", editor: null },
                { port: 3041, url: "http://127.0.0.1:3041", title: "Studio", projectRoot: "/work/header", key: "/work/header|3041", packageName: "studio", editor: null },
              ],
            }
          : url.pathname === "/api/project"
            ? { project: { path: url.searchParams.get("path"), name: path.basename(url.searchParams.get("path")), exists: true, isDirectory: true, hasPackageJson: true, packageName: "studio", hasReact: true, devScripts: ["dev"], framework: "vite", hostFramework: "react" } }
            : {}
    return { ok: true, status: 200, json: async () => body }
  }
  try {
    dom.window.eval(/<script type="module">([\s\S]*)<\/script>/.exec(startScreenPage())[1])
    await new Promise((resolve) => setTimeout(resolve, 50))
    const doc = dom.window.document
    const $ = (id) => doc.getElementById(id)
    assert.equal($("apps-note").textContent, "Picked checkout-redesign for you.")
    const picked = $("apps").querySelector('[data-port="3000"]')
    const row = [...$("apps").children].find((item) => item.contains(picked))
    row.querySelector(".app-more").click()
    const rename = [...doc.querySelectorAll(".menu-item")].find((item) => item.textContent === "Rename app")
    assert.ok(rename, "no Rename app in the start screen's overflow menu")
    rename.click()
    const field = row.querySelector(".app-rename")
    field.value = "Checkout · cart flow"
    field.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    assert.equal(row.querySelector(".app-name").textContent, "Checkout · cart flow")
    assert.equal($("apps-note").textContent, "Picked Checkout · cart flow for you.", "the line kept the folder's name")
    // A note that says something else is left alone.
    $("apps-note").textContent = "Could not check what is running."
    row.querySelector(".app-more").click()
    ;[...doc.querySelectorAll(".menu-item")].find((item) => item.textContent === "Rename app").click()
    const again = row.querySelector(".app-rename")
    again.value = "Checkout"
    again.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    assert.equal($("apps-note").textContent, "Could not check what is running.")
  } finally {
    dom.window.close()
  }
})

console.log("\nThe page you asked for")

/*
 * The chooser is where you say which app AND which page, and only the first
 * half used to survive: `http://127.0.0.1:3000/ds` started the right editor and
 * landed the browser on the app's "/".
 *
 * The path never reaches the child, and it should not — the proxy serves the
 * whole app, so one page is the same process on a different address. It has to
 * survive from the press to the moment the page is told where to go, which is
 * `/api/status` and nowhere else.
 */
async function withScreen(run) {
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  const press = (url) =>
    json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, projectRoot: project, devScript: null }),
    })
  const status = async () => (await json(`${screen.url}/api/status`)).body
  // The supervisor's side: take the choice the press made, say its proxy is up.
  const ready = async (url, current = null) => {
    const choice = await screen.nextChoice()
    screen.reportReady(url, current, choice.id)
    return choice
  }
  try {
    await run({ screen, press, status, ready })
  } finally {
    screen.close()
  }
}

await check("the page the address named is the page the browser is sent to", async () => {
  await withScreen(async ({ press, status, ready }) => {
    assert.equal((await press(`http://127.0.0.1:${app.port}/ds`)).status, 200)
    const choice = await ready("http://127.0.0.1:3456", { appUrl: `http://127.0.0.1:${app.port}` })
    assert.equal((await status()).url, "http://localhost:3456/ds")
    // The app is still the whole app. Only the browser's destination differs,
    // so what the launcher was handed has to be the origin, unchanged.
    assert.equal(choice.appUrl, `http://127.0.0.1:${app.port}`)
    assert.equal(choice.appPort, app.port)
  })
})

// Every URL this server has ever reported was a bare origin, and the page and
// the tests alike compare it as a string.
await check("a choice with no page reports exactly the URL it always did", async () => {
  for (const typed of [`http://127.0.0.1:${app.port}`, `http://127.0.0.1:${app.port}/`]) {
    await withScreen(async ({ press, status, ready }) => {
      assert.equal((await press(typed)).status, 200)
      await ready("http://127.0.0.1:3456")
      assert.equal((await status()).url, "http://localhost:3456")
    })
  }
})

// A query string is how a page says which of itself to show, and so is a
// fragment: an app with a hash router keeps its whole page there.
await check("the query string and the fragment are both part of the page", async () => {
  await withScreen(async ({ press, status, ready }) => {
    assert.equal((await press(`http://127.0.0.1:${app.port}/ds?theme=dark#row-4`)).status, 200)
    await ready("http://127.0.0.1:3456")
    assert.equal((await status()).url, "http://localhost:3456/ds?theme=dark#row-4")
  })
  await withScreen(async ({ press, status, ready }) => {
    const page = "/#/dev-tools/playground?app=demo&view=agent"
    assert.equal((await press(`http://127.0.0.1:${app.port}${page}`)).status, 200)
    await ready("http://127.0.0.1:3456")
    assert.equal((await status()).url, `http://localhost:3456${page}`)
  })
})

/*
 * Apps branch on `location.hostname === "localhost"` — a dev sign-in bypass, an
 * auth-provider allowlist. Served from `127.0.0.1`, such an app showed its
 * signed-out screen inside the editor. That happened for a typed address, a row
 * pick and a switch from the editor's chooser alike, so every editor address
 * the browser is sent to is on localhost, whatever spelling chose the app.
 */
await check("the browser is always sent to the editor on localhost", async () => {
  for (const typed of [`http://localhost:${app.port}/#/home`, `http://127.0.0.1:${app.port}/#/home`]) {
    await withScreen(async ({ press, status, ready }) => {
      assert.equal((await press(typed)).status, 200)
      const choice = await ready("http://127.0.0.1:3456")
      assert.equal((await status()).url, "http://localhost:3456/#/home")
      // The proxy is still aimed at the address that was typed.
      assert.equal(choice.appUrl, new URL(typed).origin)
    })
  }
})

/*
 * A bare address — a row click — opens the page that app was last used on.
 * Copies of one template share a home page, so the root of the app picked
 * looked like a different app.
 */
await check("a bare address opens the page that app was last used on", async () => {
  const home = fixture("home")
  const before = process.env.HOME
  process.env.HOME = home
  try {
    const { rememberPage } = await import("../runtime/last-pages.mjs")
    rememberPage({ port: app.port, projectRoot: project, page: "/#/agents/a1?view=agent" })
    await withScreen(async ({ press, status, ready }) => {
      assert.equal((await press(`http://127.0.0.1:${app.port}`)).status, 200)
      await ready("http://127.0.0.1:3456")
      assert.equal((await status()).url, "http://localhost:3456/#/agents/a1?view=agent")
    })
    // A typed page is still the page.
    await withScreen(async ({ press, status, ready }) => {
      assert.equal((await press(`http://127.0.0.1:${app.port}/#/settings`)).status, 200)
      await ready("http://127.0.0.1:3456")
      assert.equal((await status()).url, "http://localhost:3456/#/settings")
    })
  } finally {
    process.env.HOME = before
  }
})

/*
 * One app, one editor: pressing the app again does not restart its editor, so
 * the editor stays ready and keeps the page it is on. A restart here used to
 * throw away the work open in another tab on that editor. HOME is a temporary
 * folder because a bare press reads the app's saved page from the machine.
 */
await check("the same app pressed again keeps its editor and its page", async () => {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  try {
    await withScreen(async ({ press, status, ready }) => {
      await press(`http://127.0.0.1:${app.port}/ds`)
      await ready("http://127.0.0.1:3456")
      assert.equal((await status()).url, "http://localhost:3456/ds")

      const again = await press(`http://127.0.0.1:${app.port}`)
      assert.equal(again.body.existing, true)
      assert.equal((await status()).ready, true)
      assert.equal((await status()).url, "http://localhost:3456/ds")
    })
  } finally {
    process.env.HOME = before
  }
})

await check("a page does not outlive the editor it belonged to", async () => {
  await withScreen(async ({ screen, press, status, ready }) => {
    await press(`http://127.0.0.1:${app.port}/ds`)
    const first = await ready("http://127.0.0.1:3456")
    screen.reportStopped("The editor for fixture-app stopped with code 1.", first.id)
    assert.equal((await status()).ready, false)
    // A late "ready" from the editor that stopped brings nothing back.
    screen.reportReady("http://127.0.0.1:3456", null, first.id)
    assert.equal((await status()).ready, false)
    // Whatever comes up next is not the app that asked for /ds.
    await press(`http://127.0.0.1:${app.port}`)
    await ready("http://127.0.0.1:3456")
    assert.equal((await status()).url, "http://localhost:3456")
  })
})

console.log("\nPicking a row")

/*
 * The page's own script, over the page's own markup, with the loopback routes
 * answered from a table.
 *
 * Which folder a row leaves behind is a decision the page makes and the server
 * never sees, so this is the only place it can be pinned. The routes are canned
 * rather than served because the row that matters is the one a real machine has
 * to be coaxed into producing: an app whose source folder nobody can work out.
 */
const CLIENT = /<script type="module">([\s\S]*)<\/script>/.exec(startScreenPage())[1]
const STATUS = Symbol("status")

/*
 * `routes` answers a path from a function of the URL and the parsed request
 * body, ahead of the defaults; null is a 404. Every request lands in
 * `dom.requests`, so a case can say what was NOT asked for. jsdom cannot
 * navigate, and says so; each attempt lands in `dom.navigations`. `before`
 * gets the window ahead of the script, to make it a frame of something.
 */
async function mountPage(apps, projects, folders = {}, routes = {}, before = () => {}) {
  const navigations = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.forwardTo(console, { jsdomErrors: "none" })
  virtualConsole.on("jsdomError", (error) => {
    if (error.type === "not-implemented" && /navigation/i.test(error.message)) navigations.push(error.message)
    else console.error(error.cause?.stack ?? error.message)
  })
  const dom = new JSDOM(startScreenPage(), { runScripts: "outside-only", url: "http://127.0.0.1:3455/", virtualConsole })
  dom.navigations = navigations
  dom.requests = []
  before(dom.window)
  dom.window.fetch = async (target, init = {}) => {
    const url = new URL(target, "http://127.0.0.1:3455")
    const sent = init.body ? JSON.parse(init.body) : null
    dom.requests.push({ method: init.method ?? "GET", path: url.pathname + url.search, body: sent })
    const body =
      url.pathname in routes
        ? await routes[url.pathname](url, sent)
        : url.pathname === "/api/status"
          ? { ready: false, editing: null, stopped: null, editors: [] }
          : url.pathname === "/api/apps"
            ? { apps }
            : url.pathname === "/api/project"
              ? { project: projects[url.searchParams.get("path")] }
              : url.pathname === "/api/app-folder"
                ? { project: folders[new URL(url.searchParams.get("url")).port] ?? null }
                : null
    // A route answers another status with `{ [STATUS]: 502, body }`.
    if (body && body[STATUS]) return { ok: body[STATUS] < 400, status: body[STATUS], json: async () => body.body }
    return { ok: body !== null, status: body === null ? 404 : 200, json: async () => body }
  }
  dom.window.eval(CLIENT)
  // `boot()` is several awaits deep before the first row is on screen.
  await new Promise((resolve) => setTimeout(resolve, 50))
  return dom
}

/** What `describeProject` would say about a folder that is fine. */
const projectSaid = (dir) => ({
  path: dir,
  name: path.basename(dir),
  exists: true,
  isDirectory: true,
  hasPackageJson: true,
  packageName: path.basename(dir),
  hasReact: true,
  devScripts: ["dev"],
  framework: "nextjs",
  hostFramework: "react",
})

const KNOWN = "/Users/someone/Projects/host app"
const ROWS = [
  { port: 3000, url: "http://127.0.0.1:3000", title: "Host App", projectRoot: KNOWN, packageName: "host-app" },
  // The 500 page a broken dev server serves carries no absolute path, and the
  // same machine refuses `lsof -d cwd` for its owner's processes. Between them
  // there is nothing left to work the folder out from.
  { port: 3001, url: "http://127.0.0.1:3001", title: "127.0.0.1:3001", projectRoot: null, packageName: null },
]

/*
 * The dangerous one. Picking the second row used to leave the first row's
 * folder standing, so Start was enabled with THIS server and THAT app's source
 * tree — every edit written into the wrong project.
 */
await check("a row whose folder is unknown never inherits the last row's", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const rows = [...$("apps").children]
    assert.equal(rows.length, 2)

    rows[0].click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal($("url").value, "http://127.0.0.1:3000")
    assert.equal($("folder-path").value, KNOWN)
    assert.equal($("submit").disabled, false)

    rows[1].click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal($("url").value, "http://127.0.0.1:3001")
    assert.equal($("folder-path").value, "", "the other app's source tree is still in the field")
    // Said plainly, where the field it emptied is, rather than left to be noticed.
    assert.equal($("folder-error").hidden, false)
    assert.match($("folder-error").textContent, /could not|cannot/i)
    assert.match($("folder-error").textContent, /3001/)
    /*
     * The BUTTON is no longer the thing that says no — the sentence is.
     *
     * This used to assert `submit.disabled === true`, which was the whole of
     * the old refusal: a grey rectangle that could not be focused, could not be
     * hovered, and explained nothing. It is enabled now, and pressing it is how
     * a user learns what is missing. So what has to hold here is the pair that
     * actually protects the wrong project — the field is empty, and the field
     * is flagged — plus the guarantee that pressing anyway cannot start.
     */
    assert.equal($("submit").disabled, false, "the refusal is a sentence now, not a dead button")
    assert.equal($("folder-path").getAttribute("aria-invalid"), "true")

    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(dom.window.document.activeElement, $("folder-path"), "the gap did not take focus")
    assert.equal($("submit-error").hidden, false)
    assert.match($("submit-error").textContent, /folder/i)
    assert.equal($("waiting").hidden, true, "a press with no folder started something")

    // And back: the row that does know its folder fills it in again.
    rows[0].click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal($("folder-path").value, KNOWN)
    assert.equal($("folder-error").hidden, true)
    assert.equal($("folder-path").getAttribute("aria-invalid"), null)
  } finally {
    dom.window.close()
  }
})

// A path in the field is the page the user asked for, and picking the row it
// already belongs to must not throw it away.
await check("clicking the row you are already on keeps the page you typed", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000/ds?theme=dark"
    ;[...$("apps").children][0].click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal($("url").value, "http://127.0.0.1:3000/ds?theme=dark")

    // A different row is a different app, so the page goes with the origin.
    ;[...$("apps").children][1].click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal($("url").value, "http://127.0.0.1:3001")
  } finally {
    dom.window.close()
  }
})

/*
 * The screen clicks the first row on its own, so its folder is in the field
 * before anyone types. Pasting the address of a different app used to leave it
 * there: Start proxied the pasted app and wrote its edits into the first one.
 */
const PINNED = "/Users/someone/Projects/pinned app"
const ELSEWHERE = "/Users/someone/Projects/elsewhere"
const typeAddress = async (dom, value) => {
  const field = dom.window.document.getElementById("url")
  field.value = value
  field.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 400))
}

await check("a typed address brings its own app's folder", async () => {
  const rows = [
    ...ROWS,
    { port: 3041, url: "http://127.0.0.1:3041", title: "Pinned", projectRoot: PINNED, packageName: "pinned" },
  ]
  const dom = await mountPage(rows, { [KNOWN]: projectSaid(KNOWN), [PINNED]: projectSaid(PINNED) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("folder-path").value, KNOWN, "boot did not pick the first row")
    const typed = "http://localhost:3041/#/dev-tools/playground?app=demo"
    await typeAddress(dom, typed)
    assert.equal($("folder-path").value, PINNED, "the first row's folder stayed for another app")
    assert.equal($("url").value, typed, "the typed page was replaced")
  } finally {
    dom.window.close()
  }
})

// Copies of one template share its page title; every row is named by its folder.
await check("rows are named by their folders, not their shared titles", async () => {
  const rows = [
    { port: 3000, url: "http://127.0.0.1:3000", title: "Studio", projectRoot: KNOWN, packageName: "studio" },
    { port: 3041, url: "http://127.0.0.1:3041", title: "Studio", projectRoot: PINNED, packageName: "studio" },
    { port: 4200, url: "http://127.0.0.1:4200", title: "Docs", projectRoot: ELSEWHERE, packageName: "docs" },
  ]
  const dom = await mountPage(rows, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const names = [...$("apps").querySelectorAll(".app-name")].map((node) => node.textContent)
    assert.deepEqual(names, ["host app", "pinned app", "elsewhere"])
    assert.match($("apps-note").textContent, /host app/)
  } finally {
    dom.window.close()
  }
})

await check("an address no row lists asks the server for its folder", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, { 4555: projectSaid(ELSEWHERE) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await typeAddress(dom, "http://localhost:4555")
    assert.equal($("folder-path").value, ELSEWHERE)

    // Nobody can say where this one is, so the field empties and says why.
    await typeAddress(dom, "http://localhost:4666")
    assert.equal($("folder-path").value, "")
    assert.equal($("folder-error").hidden, false)
    assert.match($("folder-error").textContent, /4666/)
  } finally {
    dom.window.close()
  }
})

await check("a folder the user typed stays when the address changes", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN), [ELSEWHERE]: projectSaid(ELSEWHERE) }, {
    4555: projectSaid(PINNED),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("folder-path").value = ELSEWHERE
    $("folder-path").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    await typeAddress(dom, "http://localhost:4555")
    assert.equal($("folder-path").value, ELSEWHERE)
  } finally {
    dom.window.close()
  }
})

await check("pressing Start editing retries folder lookup when an earlier lookup for the same address found nothing", async () => {
  let calls = 0
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/app-folder": () => {
      calls += 1
      return calls === 1 ? { project: null, running: false } : { project: projectSaid(ELSEWHERE), running: true }
    },
    "/api/start": () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await typeAddress(dom, "http://localhost:3056/")
    assert.equal(calls, 1)
    assert.equal($("folder-path").value, "")

    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(calls, 2)
    assert.equal($("folder-path").value, ELSEWHERE)
    const started = dom.requests.find((request) => request.path === "/api/start")
    assert.ok(started, `Start editing failed after retry: ${$("submit-error").textContent}`)
    assert.deepEqual(started.body, { url: "http://localhost:3056/", projectRoot: ELSEWHERE, devScript: null })
  } finally {
    dom.window.close()
  }
})

await check("typing the address of a listed row with no folder still asks /api/app-folder", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, { 3001: projectSaid(ELSEWHERE) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await typeAddress(dom, "http://localhost:3001/")
    assert.equal($("folder-path").value, ELSEWHERE)
  } finally {
    dom.window.close()
  }
})

// ── The front door on a cold boot ───────────────────────────────────────────

/*
 * THE STATE THE PRODUCT IS MET IN, and the one it used to answer worst.
 *
 * Nothing running, nothing typed. Measured before this rework: two tab stops on
 * the whole page, both of them empty text fields; zero buttons, because the
 * only one was `disabled` and a disabled button leaves the tab order; zero
 * headings; zero live regions; and `#hint` explicitly blanked, so the single
 * sentence that could have said what the screen wanted was the one branch that
 * rendered nothing.
 *
 * Every case in this section is that measurement turned into a guard. They are
 * about REACHABILITY and being TOLD — not about the specific wording, which is
 * free to improve without failing a test.
 */
console.log("\nA cold boot with nothing running")

const coldPage = () => mountPage([], {})

/*
 * Every word the card is actually showing, in DOM order.
 *
 * `hidden` is honored, and so is the one thing this screen hides with a class
 * rather than the attribute: the list's heading and the "or" rule, which are
 * furniture for a choice and are gone when there is nothing to choose between.
 * jsdom has no cascade worth trusting, so that pair is matched by hand rather
 * than read off `getComputedStyle` — which is also why the budget below is a
 * floor on prose and not a layout measurement.
 */
function shownWords(dom) {
  const document = dom.window.document
  const form = document.getElementById("form")
  const parts = []
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.textContent.trim()
        if (text) parts.push(text)
      } else if (child.nodeType === 1 && !child.hasAttribute("hidden")) {
        const furniture = child.id === "apps-label" || child.classList.contains("or")
        if (furniture && !form.classList.contains("has-apps")) continue
        walk(child)
      }
    }
  }
  walk(document.querySelector("main.card"))
  return parts.join(" ").split(/\s+/).filter(Boolean)
}

/*
 * THE COUNT IS THE POINT, and it is the one thing prose regression can't hide
 * behind.
 *
 * Every sentence this screen accumulated was individually defensible: a hint
 * per state, a help paragraph per field, a recovery clause per error. Ninety-six
 * words in the state a first-time user meets, all of them correct, none of them
 * skimmable. The structure carries it now — a list, a rule reading "or", two
 * labelled boxes — so what is left to read is what the structure cannot say.
 *
 * A budget rather than a fixed number, because the wording is still free to
 * move; a budget with this much room is still less than a quarter of what it
 * replaced, and a paragraph cannot be added back under it.
 */
await check("a cold boot is read in one breath, not six sentences", async () => {
  const dom = await coldPage()
  try {
    const words = shownWords(dom)
    assert.ok(
      words.length <= 28,
      `the cold-boot card shows ${words.length} words (was 96): ${words.join(" ")}`
    )
    const $ = (id) => dom.window.document.getElementById(id)
    // The one fact a user cannot see for themselves — whether anything is up.
    assert.match($("apps-note").textContent, /no dev server is running/i)
    /*
     * And the hint says NOTHING here, which is the inverse of what this case
     * used to assert. It required "Fill in both fields above" — a sentence
     * describing two visibly empty boxes to the person looking at them. The
     * hint's job is now only the facts the screen holds and the screen does not
     * show, and on a cold boot it holds none.
     */
    assert.equal($("hint").hidden, true, "the hint is narrating the layout again")
  } finally {
    dom.window.close()
  }
})

/*
 * The two answers, as two groups rather than as a sentence explaining that
 * there are two. The heading over the list and the "or" above the fields exist
 * only to tell them apart, so they come and go with the list itself — with
 * nothing running there is no alternative for the fields to be the second of.
 */
await check("the two ways in are two groups, and the second only exists beside a first", async () => {
  const cold = await coldPage()
  try {
    assert.equal(cold.window.document.getElementById("form").classList.contains("has-apps"), false)
  } finally {
    cold.window.close()
  }

  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const document = dom.window.document
    assert.equal(document.getElementById("form").classList.contains("has-apps"), true)
    // The rule carries one word, which is the whole of what it has to say: the
    // fields are an alternative to the list, not the next step after it.
    const or = document.querySelector(".or")
    assert.ok(or, "nothing on the screen says the two groups are alternatives")
    assert.equal(or.textContent.trim().toLowerCase(), "or")
    // And it sits between them, in reading order.
    const apps = document.getElementById("apps")
    assert.ok(
      apps.compareDocumentPosition(or) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      "the or rule is not between the list and the fields"
    )
    assert.ok(
      or.compareDocumentPosition(document.getElementById("url")) &
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING
    )
  } finally {
    dom.window.close()
  }
})

/*
 * A paragraph under every field is how the last pass answered "what goes here",
 * and two of the three said what the label and the placeholder already said.
 * What survives is the single fact neither can carry: how macOS is made to give
 * up an absolute path at all.
 */
await check("the fields are labelled and exampled, not annotated", async () => {
  const dom = await coldPage()
  try {
    const document = dom.window.document
    const url = document.getElementById("url")
    assert.equal(url.getAttribute("aria-describedby"), null, "the address field grew help again")
    assert.equal(document.getElementById("url-help"), null)
    // The placeholder is the example the deleted sentence was describing.
    assert.match(url.getAttribute("placeholder"), /^https?:\/\//)
    assert.match(document.getElementById("folder-path").getAttribute("placeholder"), /^[/~]/)
    const help = [...document.querySelectorAll(".fields .note")]
    assert.equal(help.length, 1, `${help.length} help paragraphs under two fields`)
    assert.equal(help[0].id, "folder-help")
    // Both fields still have a visible, associated label — the placeholder is
    // an example and vanishes on input, so it is never the naming.
    for (const id of ["url", "folder-path"]) {
      const label = document.querySelector(`label[for="${id}"]`)
      assert.ok(label && label.textContent.trim() !== "", `no visible label for ${id}`)
    }
  } finally {
    dom.window.close()
  }
})

await check("there is something to press, and pressing it says what is missing", async () => {
  const dom = await coldPage()
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("submit").disabled, false, "the only action on a cold boot is unreachable")

    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The gap gets the focus AND the sentence. An announcement alone still
    // leaves a sighted keyboard user hunting for which of two fields is meant.
    assert.equal(dom.window.document.activeElement, $("url"))
    assert.equal($("url").getAttribute("aria-invalid"), "true")
    assert.equal($("submit-error").hidden, false)
    assert.match($("submit-error").textContent, /address/i)

    // Answer that one, and the press moves to the next unanswered question
    // rather than repeating the one just closed.
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(dom.window.document.activeElement, $("folder-path"))
    assert.match($("submit-error").textContent, /folder/i)
    assert.equal($("url").getAttribute("aria-invalid"), null, "the answered field is still flagged")
  } finally {
    dom.window.close()
  }
})

await check("the button keeps one name, whatever the screen is about to do", async () => {
  const dom = await coldPage()
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const cold = $("submit").textContent
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // It used to flip between "Start designing" and "Start app & designing" as
    // the user typed — a control that changes identity under the hand reaching
    // for it. Which of the two happens is the hint's job now, and it says so.
    assert.equal($("submit").textContent, cold)
  } finally {
    dom.window.close()
  }
})

await check("every async message has somewhere to be announced from", async () => {
  const dom = await coldPage()
  try {
    const document = dom.window.document
    // Measured at zero before this rework: the scan result, every refusal, the
    // progress and the crash sentence all appeared with no focus move and no
    // announcement of any kind.
    for (const id of ["apps-note", "hint"]) {
      assert.equal(document.getElementById(id).getAttribute("role"), "status", id)
    }
    /*
     * The waiting heading is the exception, and deliberately so.
     *
     * It carried `role="status"` for a while. An explicit role replaces the
     * implicit one, so that made it a live region and left the waiting view
     * with no heading at all — while the comment above it in the document
     * claimed a heading was exactly what it was. It bought nothing either: it
     * sits inside `#waiting`, which is `hidden` until the state arrives, and a
     * live region revealed with its text already in it does not reliably
     * announce.
     *
     * What announces the sentence is `waitForEditor` moving focus to it, which
     * is the same line that rescues the keyboard from being stranded. So the
     * guarantee here is the heading and the focus target, not a role.
     */
    const progress = document.getElementById("progress")
    assert.equal(progress.getAttribute("role"), null, "the waiting heading is not a live region")
    assert.equal(progress.tagName, "H2")
    assert.equal(progress.tabIndex, -1, "nothing can move focus to the waiting view")
    for (const id of ["apps-error", "submit-error", "stopped"]) {
      assert.equal(document.getElementById(id).getAttribute("role"), "alert", id)
    }
    // The field errors take the other route: tied to their field rather than
    // announced loose, which is what `aria-describedby` on the input is for.
    assert.match(
      document.getElementById("folder-path").getAttribute("aria-describedby"),
      /folder-error/
    )
  } finally {
    dom.window.close()
  }
})

await check("the card is navigable by heading, and says which face is up", async () => {
  const dom = await coldPage()
  try {
    const document = dom.window.document
    const headings = [...document.querySelectorAll("h1, h2")].map((node) => node.textContent.trim())
    // One title on screen, and it is the face's question rather than the
    // product's name — the h1 was a `dezzi` wordmark over every face.
    const titles = [...document.querySelectorAll("h1")].filter((node) => !node.closest("[hidden]"))
    assert.deepEqual(
      titles.map((node) => node.textContent.trim()),
      ["Choose an app to edit"]
    )
    // The other face has a title of its own, so a non-visual reader can tell
    // which one is up.
    assert.equal(document.getElementById("current-name").tagName, "H1")
    // The list's own heading, which is also the radiogroup's accessible name.
    assert.ok(headings.some((text) => /^apps$/i.test(text)))
    assert.equal(document.getElementById("apps-label").classList.contains("sr-only"), true)
  } finally {
    dom.window.close()
  }
})

/*
 * An editor that is already up is one question and its answers. It was a
 * wordmark, a "Now editing" label, the name and "Open the editor" — four slots
 * for one fact, with the product's name above the reader's app.
 */
const SHOP = {
  id: "e1",
  state: "ready",
  name: "shop",
  appUrl: "http://127.0.0.1:3000",
  appPort: 3000,
  projectRoot: "/Users/me/Projects/shop",
  packageName: "shop-web",
  url: "http://localhost:3456/",
}
const statusOf = (editors) => ({
  ready: editors.at(-1)?.state === "ready",
  url: editors.at(-1)?.url ?? null,
  editing: editors.at(-1) ?? null,
  stopped: null,
  editors,
})

await check("an editor that is already up is one question with its answers", async () => {
  const dom = await mountPage([], {}, {}, { "/api/status": () => statusOf([SHOP]) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("current").hidden, false)
    assert.equal($("editors").querySelector("a.primary").getAttribute("href"), "http://localhost:3456/")
    // Everything the face shows, in order — the chooser's title goes with it.
    // Named by its folder, not its package, and once: the heading says it.
    assert.equal(
      shownWords(dom).join(" "),
      "Continue editing shop? 127.0.0.1:3000 · ~/Projects/shop Continue Stop Open another app"
    )

    $("current-change").click()
    assert.equal($("current").hidden, true)
    assert.equal($("choose-title").hidden, false)
    assert.equal($("form").hidden, false)
  } finally {
    dom.window.close()
  }
})

console.log("\nSeveral editors at once")

const DOCS = {
  id: "e2",
  state: "starting",
  name: "docs",
  appUrl: "http://127.0.0.1:4200",
  appPort: 4200,
  projectRoot: "/Users/me/Projects/docs",
  packageName: "docs",
  url: null,
}

await check("every running editor is listed with its own Continue and Stop", async () => {
  const dom = await mountPage([], {}, {}, { "/api/status": () => statusOf([SHOP, DOCS]) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    // No one name fits several, so the heading asks without one.
    assert.equal($("current-name").textContent, "Continue editing?")
    const items = [...$("editors").children]
    assert.equal($("editors").tagName, "UL")
    assert.equal($("editors").getAttribute("aria-labelledby"), "current-name")
    assert.deepEqual(items.map((item) => item.querySelector(".editor-name").textContent), ["shop", "docs"])
    const [shop, docs] = items
    assert.equal(shop.querySelector("a.primary").getAttribute("href"), "http://localhost:3456/")
    // Two Continue links on one screen are told apart by the app they open.
    assert.equal(shop.querySelector("a.primary").getAttribute("aria-label"), "Continue editing shop")
    assert.equal(shop.querySelector("button").getAttribute("aria-label"), "Stop shop")
    // Still starting: no address to go to yet, and it says so.
    assert.equal(docs.querySelector("a"), null)
    assert.equal(docs.querySelector(".editor-starting").textContent, "Starting…")
    assert.equal(docs.querySelector("button").textContent, "Stop")
    assert.equal($("current-change").textContent, "Open another app")
  } finally {
    dom.window.close()
  }
})

await check("a starting editor gains its Continue without a reload", async () => {
  let editors = [SHOP, DOCS]
  const dom = await mountPage([], {}, {}, { "/api/status": () => statusOf(editors) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    editors = [SHOP, { ...DOCS, state: "ready", url: "http://localhost:3458/ds" }]
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const docs = [...$("editors").children][1]
    assert.equal(docs.querySelector("a.primary").getAttribute("href"), "http://localhost:3458/ds")
  } finally {
    dom.window.close()
  }
})

await check("Open another app shows the chooser and stops nothing", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, { "/api/status": () => statusOf([SHOP]) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("current-change").click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal($("form").hidden, false)
    assert.equal(dom.window.document.activeElement, $("url"))
    assert.deepEqual(dom.requests.filter((request) => request.method === "POST"), [])
  } finally {
    dom.window.close()
  }
})

await check("Stop ends that one editor and the card keeps the rest", async () => {
  let editors = [SHOP, { ...DOCS, state: "ready", url: "http://localhost:3458/" }]
  const rows = [
    { ...ROWS[0], editor: null },
    { port: 4200, url: "http://127.0.0.1:4200", title: "Docs", projectRoot: "/Users/me/Projects/docs", packageName: "docs", editor: { id: "e2", url: "http://localhost:3458/" } },
  ]
  const dom = await mountPage(rows, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/status": () => statusOf(editors),
    "/api/stop": (url, sent) => {
      editors = editors.filter((editor) => editor.id !== sent.id)
      return { ok: true }
    },
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const stop = [...$("editors").children][1].querySelector("button")
    stop.focus()
    stop.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(dom.requests.find((request) => request.path === "/api/stop").body, { id: "e2" })
    assert.equal($("editors").children.length, 1)
    assert.equal($("current-name").textContent, "Continue editing shop?")
    // The focused Stop went with its entry, so focus lands on the card's heading
    // rather than on <body>.
    assert.equal(dom.window.document.activeElement, $("current-name"))
    // And its row in the list is no longer marked open.
    assert.equal($("apps").querySelector('[data-port="4200"] .app-open'), null)

    // The last Stop leaves nothing to continue, so the chooser comes back.
    $("editors").querySelector("button").click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal($("current").hidden, true)
    assert.equal($("form").hidden, false)
  } finally {
    dom.window.close()
  }
})

await check("running apps already being edited are deduplicated out of the list, with no Editing label", async () => {
  const rows = [{ ...ROWS[0], editor: { id: "e1", url: "http://localhost:3456/" } }, { ...ROWS[1], editor: null }]
  const dom = await mountPage(rows, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const items = [...dom.window.document.getElementById("apps").children]
    assert.deepEqual(items.map((item) => item.dataset.port), ["3001"])
    assert.equal(items[0].querySelector(".app-open"), null)
  } finally {
    dom.window.close()
  }
})

await check("the pre-pick is the first visible running app, and all-open leaves a factual note", async () => {
  const rows = [
    { ...ROWS[0], editor: { id: "e1", url: "http://localhost:3456/" } },
    { port: 3041, url: "http://127.0.0.1:3041", title: "Pinned", projectRoot: PINNED, packageName: "pinned", editor: null },
    { port: 3042, url: "http://127.0.0.1:3042", title: "Extra", projectRoot: KNOWN, packageName: "extra", editor: null },
  ]
  const dom = await mountPage(rows, { [KNOWN]: projectSaid(KNOWN), [PINNED]: projectSaid(PINNED) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.deepEqual([...$("apps").children].map((item) => item.dataset.port), ["3041", "3042"])
    assert.equal($("apps").querySelector('[aria-checked="true"]').dataset.port, "3041")
    assert.equal($("apps-note").textContent, "Picked pinned app for you.")
  } finally {
    dom.window.close()
  }

  const all = rows.map((row) => ({ ...row, editor: { id: "e" + row.port, url: "http://localhost:3456/" } }))
  const full = await mountPage(all, { [KNOWN]: projectSaid(KNOWN), [PINNED]: projectSaid(PINNED) })
  try {
    assert.equal(full.window.document.getElementById("apps").children.length, 0)
    assert.equal(full.window.document.getElementById("apps-note").textContent, "All running apps are already open.")
  } finally {
    full.window.close()
  }
})

await check("Start for an app that is open goes to its editor when typed directly", async () => {
  const rows = [{ ...ROWS[0], editor: { id: "e1", url: "http://localhost:3456/" } }]
  const dom = await mountPage(rows, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/start": () => ({ ok: true, id: "e1", existing: true }),
    // Held not-ready so the wait can be read; a real answer is ready at once.
    "/api/status": (url) => (url.searchParams.get("id") ? { ready: false, url: null, editing: null, stopped: null } : statusOf([])),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal($("progress-text").textContent, "Opening host app…")
    // Nothing compiles for an editor that is already up, so nothing says it will.
    assert.equal($("waiting-note").hidden, true)
    // It may be open in another tab, and opening it is no reason to end it.
    assert.equal($("waiting-stop").hidden, true)
    assert.ok(dom.requests.some((request) => request.path === "/api/status?id=e1"), "the wait did not ask about its own editor")
  } finally {
    dom.window.close()
  }
})

/*
 * Other editors are ready while this one starts, so the global status says
 * ready. Polling it would send the tab to whichever app was chosen last.
 */
await check("the wait follows its own editor, not the latest one", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/start": () => ({ ok: true, id: "e9", existing: false }),
    "/api/status": (url) =>
      url.searchParams.get("id") === "e9"
        ? { ready: false, editing: null, stopped: "The editor for host app stopped with code 1." }
        : statusOf([]),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const before = dom.requests.length
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal($("form").hidden, false)
    assert.equal($("stopped").textContent, "The editor for host app stopped with code 1.")
    const asked = dom.requests.slice(before).map((request) => request.path)
    assert.ok(asked.includes("/api/status?id=e9"))
    assert.ok(!asked.includes("/api/status"), "the wait read the global status")
  } finally {
    dom.window.close()
  }
})

await check("the wait says what it is doing, and never Switching", async () => {
  const page = startScreenPage()
  assert.doesNotMatch(page, /Switching/)
  assert.doesNotMatch(page, /Switch app/)
  assert.match(page, /"Starting your app…"/)
  assert.match(page, /"Starting the editor…"/)
})

/*
 * Inside the Mac app this page is a Home tab. The vendor's socket takes one
 * client, so a Home tab that loaded an editor another tab shows disconnected
 * that tab and lost its unsent edits. The desk knows which tab shows what.
 */
const DESK = "http://127.0.0.1:3454"
const deskFrame = (sent, origin = DESK) => (window) => {
  window.name = "dezzi-desk:home-1"
  Object.defineProperty(window.location, "ancestorOrigins", { value: [origin], configurable: true })
  Object.defineProperty(window, "parent", {
    // Cloned, as a real postMessage would, out of the page's realm.
    value: { postMessage: (message, target) => sent.push({ message: structuredClone(message), target }) },
    configurable: true,
  })
}
const pressStart = async (dom, ms = 80) => {
  dom.window.document.getElementById("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, ms))
}
const READY_E9 = { ...DOCS, id: "e9", name: "host app", state: "ready", url: "http://localhost:3458/" }

await check("inside the desk, a ready editor is asked of the desk, not loaded into the Home tab", async () => {
  let started = false
  const routes = {
    "/api/start": () => {
      started = true
      return { ok: true, id: "e9", existing: false }
    },
    "/api/status": (url) =>
      url.searchParams.get("id") ? { ready: true, url: READY_E9.url, stopped: null } : statusOf(started ? [READY_E9] : []),
  }
  const sent = []
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, routes, deskFrame(sent))
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await pressStart(dom)
    assert.deepEqual(sent, [{ message: { type: "dezzi-desk:go", url: READY_E9.url }, target: DESK }])
    assert.deepEqual(dom.navigations, [], "the Home tab loaded the editor itself")
    // In case the desk keeps this tab, it shows the chooser, not the card.
    assert.equal($("current").hidden, true)
    assert.equal($("form").hidden, false)
    assert.equal(dom.window.document.activeElement, $("url"))
  } finally {
    dom.window.close()
  }

  // A browser tab, and a frame of anything that is not a loopback desk, go there.
  for (const before of [() => {}, deskFrame([], "https://example.com")]) {
    started = false
    const tab = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, routes, before)
    try {
      await pressStart(tab)
      assert.equal(tab.navigations.length, 1, "the tab did not go to its editor")
    } finally {
      tab.window.close()
    }
  }
})

await check("inside the desk, submitting an explicit page path asks the desk to navigate there", async () => {
  const sent = []
  const targetUrl = "http://localhost:3456/redesign/t1/"
  const routes = {
    "/api/app-folder": () => ({ project: projectSaid(KNOWN), running: true }),
    "/api/start": () => ({ ok: true, id: "e9", existing: true, url: targetUrl }),
    "/api/status": (url) =>
      url.searchParams.get("id") ? { ready: true, url: targetUrl, stopped: null } : statusOf([READY_E9]),
  }
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, routes, deskFrame(sent))
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://localhost:3000/redesign/t1/"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    await pressStart(dom)
    assert.deepEqual(sent, [{ message: { type: "dezzi-desk:go", url: targetUrl, navigate: true }, target: DESK }])
  } finally {
    dom.window.close()
  }
})

/*
 * The desk's + opens a Home tab to add an app. Every running editor is already
 * a tab there, or an Editing row in the list, so the card is skipped.
 */
await check("a Home tab in the desk opens on the chooser even with editors running", async () => {
  const sent = []
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, { "/api/status": () => statusOf([SHOP]) }, deskFrame(sent))
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("current").hidden, true, "the Continue card came up in the desk")
    assert.equal($("choose-title").hidden, false)
    assert.equal($("form").hidden, false)
    assert.deepEqual(sent, [])
  } finally {
    dom.window.close()
  }

  // In the Mac app, dezzi-desk:tabs deduplicates open tabs while keeping closed-tab warm editors reachable.
  const tabRows = [
    { ...ROWS[0], key: `${KNOWN}|3000`, editor: { id: "e1", url: "http://localhost:3456/" } },
    { port: 3041, url: "http://127.0.0.1:3041", title: "Pinned", projectRoot: PINNED, key: `${PINNED}|3041`, packageName: "pinned", editor: { id: "e2", url: "http://localhost:3458/" } },
    { ...ROWS[1], key: "|3001", editor: null },
  ]
  const tabDom = await mountPage(tabRows, { [KNOWN]: projectSaid(KNOWN), [PINNED]: projectSaid(PINNED) }, {}, {}, deskFrame([]))
  try {
    const { window } = tabDom
    const $ = (id) => window.document.getElementById(id)
    const ports = () => [...$("apps").children].map((item) => item.dataset.port)
    assert.deepEqual(ports(), ["3001"])
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: "dezzi-desk:tabs", editors: ["http://localhost:3456"], apps: [`${KNOWN}|3000`] },
      origin: DESK,
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(ports(), ["3041", "3001"])
    assert.equal($("apps").querySelector(".app-open"), null)
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: "dezzi-desk:tabs", editors: [], apps: [] },
      origin: DESK,
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(ports(), ["3000", "3041", "3001"])
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: "dezzi-desk:tabs", editors: ["http://localhost:3456"], apps: [`${KNOWN}|3000`] },
      origin: "http://localhost:9999",
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(ports(), ["3000", "3041", "3001"])
  } finally {
    tabDom.window.close()
  }

  // A browser tab still gets the card, and its Continue stays a plain link.
  const click = (dom, link) =>
    link.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  const tab = await mountPage([], {}, {}, { "/api/status": () => statusOf([SHOP]) })
  try {
    assert.equal(tab.window.document.getElementById("current").hidden, false)
    assert.equal(click(tab, tab.window.document.querySelector("#editors a.primary")), true)
  } finally {
    tab.window.close()
  }
})

// Started outside this screen, so it has no id here and nothing to wait for.
await check("an editor started elsewhere is opened at once, not waited on", async () => {
  const elsewhere = "http://localhost:3470/"
  const routes = { "/api/start": () => ({ ok: true, id: null, existing: true, url: elsewhere }) }
  const tab = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, routes)
  try {
    await pressStart(tab)
    assert.equal(tab.navigations.length, 1)
    assert.ok(!tab.requests.some((request) => request.path.startsWith("/api/status?id")), "the page polled an id it was never given")
  } finally {
    tab.window.close()
  }

  const sent = []
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, routes, deskFrame(sent))
  try {
    await pressStart(dom)
    assert.deepEqual(sent, [{ message: { type: "dezzi-desk:go", url: elsewhere }, target: DESK }])
    assert.deepEqual(dom.navigations, [])
  } finally {
    dom.window.close()
  }
})

const pollsOf = (dom, id) => dom.requests.filter((request) => request.path === "/api/status?id=" + id).length

await check("Stop on the wait ends the editor being started and comes back with no error", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/start": () => ({ ok: true, id: "e9", existing: false }),
    "/api/status": (url) => (url.searchParams.get("id") ? { ready: false, url: null, stopped: null } : statusOf([])),
    "/api/stop": () => ({ ok: true }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await pressStart(dom)
    assert.equal($("waiting-stop").hidden, false)
    assert.equal($("waiting-stop").textContent, "Stop")
    assert.equal($("waiting-stop").getAttribute("aria-label"), "Stop host app")
    assert.equal($("waiting-back").textContent, "Back")
    $("waiting-stop").click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(dom.requests.find((request) => request.path === "/api/stop").body, { id: "e9" })
    assert.equal($("waiting").hidden, true)
    assert.equal($("form").hidden, false)
    assert.equal($("stopped").hidden, true, "stopping on purpose is not an error")
    assert.equal(dom.window.document.activeElement, $("url"))
    const polls = pollsOf(dom, "e9")
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(pollsOf(dom, "e9"), polls, "the wait goes on polling an editor that was stopped")
  } finally {
    dom.window.close()
  }
})

await check("Back leaves the editor starting and shows it on the card", async () => {
  let started = false
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/start": () => {
      started = true
      return { ok: true, id: "e9", existing: false }
    },
    "/api/status": (url) =>
      url.searchParams.get("id")
        ? { ready: false, url: null, stopped: null }
        : statusOf(started ? [{ ...READY_E9, state: "starting", url: null }] : []),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await pressStart(dom)
    $("waiting-back").click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.ok(!dom.requests.some((request) => request.path === "/api/stop"), "Back stopped the editor")
    assert.equal($("current").hidden, false)
    assert.equal($("editors").querySelector(".editor-starting").textContent, "Starting…")
    assert.equal(dom.window.document.activeElement, $("current-name"))
    assert.equal($("stopped").hidden, true)
    const polls = pollsOf(dom, "e9")
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(pollsOf(dom, "e9"), polls, "the wait still polls, and would move the tab")
  } finally {
    dom.window.close()
  }
})

// ── The list of running apps ────────────────────────────────────────────────

console.log("\nThe list of running apps")

await check("the list is one choice, not a row of independent switches", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("apps").getAttribute("role"), "radiogroup")
    assert.equal($("apps").getAttribute("aria-labelledby"), "apps-label")
    const rows = [...$("apps").querySelectorAll(".app")]
    for (const row of rows) {
      assert.equal(row.getAttribute("role"), "radio")
      // `aria-pressed` announced "toggle button, pressed" — a promise of
      // independent on/off per row, where picking one un-picks every other.
      assert.equal(row.getAttribute("aria-pressed"), null)
    }
    assert.deepEqual(rows.map((row) => row.getAttribute("aria-checked")), ["true", "false"])
    // One tab stop for the whole group, on the row the eye is already on —
    // not one stop per detected app.
    assert.deepEqual(rows.map((row) => row.tabIndex), [0, -1])
  } finally {
    dom.window.close()
  }
})

await check("arrowing the list moves the choice, not just the cursor", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const rows = [...$("apps").querySelectorAll(".app")]
    rows[0].focus()
    rows[0].dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    // In a radiogroup the arrows carry the selection with the focus, so
    // arrowing down the list is the same gesture as clicking down it.
    assert.equal(dom.window.document.activeElement, rows[1])
    assert.equal(rows[1].getAttribute("aria-checked"), "true")
    assert.equal($("url").value, "http://127.0.0.1:3001")
  } finally {
    dom.window.close()
  }
})

await check("a choice made for you is said out loud, not only tinted", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    // The tint that used to be the only signal measured 1.44:1 against an
    // unchosen row, and its border resolved to the same value as its fill.
    assert.match($("apps-note").textContent, /picked/i)
    // Named by its folder, as the row is.
    assert.match($("apps-note").textContent, /host app/)
    // The non-color half, which is the one that survives forced-colors.
    const chosen = $("apps").querySelector('[aria-checked="true"]')
    assert.ok(chosen.querySelector(".app-check"), "nothing marks the chosen row but its fill")
  } finally {
    dom.window.close()
  }
})

/*
 * Worktrees of one repository all serve from a folder with the same name, so
 * four rows read "ui". The name given to a tab in the Mac app is keyed by the
 * same folder and port, and the row and the sentence say it (DESIGN.md, Tab names).
 */
await check("a name given to the app's tab names its row and the sentence", async () => {
  const named = ROWS.map((row, index) => (index === 0 ? { ...row, givenName: "Host · main" } : row))
  const dom = await mountPage(named, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const [first, second] = [...$("apps").children]
    assert.equal(first.querySelector(".app-name").textContent, "Host · main")
    assert.equal(first.querySelector(".app-name").title, "Host · main")
    assert.match($("apps-note").textContent, /Host · main/, "the sentence names the folder, not the row's name")
    // A row with no given name keeps its fallback.
    assert.equal(second.querySelector(".app-name").textContent, "Untitled app")
  } finally {
    dom.window.close()
  }
})

await check("an untitled server is named, not made to stutter its own address", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const row = [...$("apps").children][1]
    // `scanLocalApps` labels a titleless server with its own address, and the
    // row then appends the port: "127.0.0.1:3001:3001".
    assert.equal(row.querySelector(".app-name").textContent, "Untitled app")
    assert.equal(row.querySelector(".app-port").textContent, ":3001")
    /*
     * The SENTENCE names the same thing the row does, plus the one fact that
     * tells two untitled servers apart.
     *
     * This asserted the bare address for a while, which was the other half of
     * the same bug rather than a fix: the prose then said "127.0.0.1:3001"
     * while the row it pointed at said "Untitled app", so the one name on
     * screen and the one name in the sentence were different strings. Two
     * untitled servers is the case that shows it, which is why the fixture has
     * two.
     */
    row.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const said = $("folder-error").textContent
    assert.match(said, /untitled app/i, "the sentence does not say what the row says")
    assert.match(said, /3001/, "the sentence cannot be tied to one of two untitled rows")
  } finally {
    dom.window.close()
  }
})

// ── Being told why, rather than being stopped ───────────────────────────────

console.log("\nBeing told why")

/** A folder the editor cannot do anything with, described honestly. */
const brokenProject = (dir, over) => ({ ...projectSaid(dir), ...over })

await check("a folder with no package.json is told so, not told about its scripts", async () => {
  const dir = "/Users/someone/Projects"
  const dom = await mountPage([], {
    [dir]: brokenProject(dir, { hasPackageJson: false, devScripts: [], hasReact: false, framework: null, hostFramework: null }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    $("folder-path").value = dir
    $("folder-path").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    /*
     * It used to say "That folder has no dev script in its package.json." for
     * this, which is a dead end AND untrue in the commonest case: pointing at a
     * parent folder reported a missing script in a file that does not exist.
     * It names both things a project folder holds, since a folder of pages
     * has no package.json and is still a project.
     */
    assert.match($("hint").textContent, /no package\.json or HTML page/i, "the sentence names nothing to look for")
  } finally {
    dom.window.close()
  }
})

await check("a folder of pages with no package.json is a project, and asks for nothing", async () => {
  const dir = "/Users/someone/Projects/one-pager"
  const dom = await mountPage([], {
    [dir]: brokenProject(dir, { hasPackageJson: false, devScripts: [], hasReact: false, framework: "html", hostFramework: "html" }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    $("folder-path").value = dir
    $("folder-path").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    // No server is known on that port, so starting one is the only open question.
    assert.match($("hint").textContent, /no dev script/i)
    assert.doesNotMatch($("hint").textContent, /package\.json or HTML page|React, Angular/)
  } finally {
    dom.window.close()
  }
})

await check("a pasted page of a static server finds its folder, and starts with no script to run", async () => {
  // The server is up but off the list: its root is plain text, and it mounts
  // folders under a prefix, so only the page says which folder this is.
  const dir = "/Users/someone/Projects/Command Center/one-pager"
  const asked = []
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/app-folder": (url) => {
      asked.push(url.searchParams.get("url"))
      return {
        project: brokenProject(dir, { hasPackageJson: false, packageName: null, devScripts: [], hasReact: false, framework: "html", hostFramework: "html" }),
        running: true,
      }
    },
    "/api/start": () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const address = "http://localhost:4099/p/Command%20Center/one-pager/index.html#connect"
    $("url").value = address
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.deepEqual(asked, [address])
    assert.equal($("folder-path").value, dir)
    assert.equal($("hint").textContent, "", "an app that is already up was asked for a dev script")
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 250))
    const start = dom.requests.find((request) => request.path === "/api/start")
    assert.ok(start, `the press was refused: ${$("submit-error").textContent}`)
    assert.deepEqual(start.body, { url: address, projectRoot: dir, devScript: null })
  } finally {
    dom.window.close()
  }
})

await check("a page address on a listed port is looked up by its page, not by the row", async () => {
  // One static server can serve several folders on one port.
  const other = "/Users/someone/Projects/another-site"
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/app-folder": () => ({
      project: brokenProject(other, { hasPackageJson: false, packageName: null, devScripts: [], hasReact: false, framework: "html", hostFramework: "html" }),
      running: true,
    }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000/p/another-site/"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal($("folder-path").value, other)
    // A route of the app itself keeps the row's folder.
    $("url").value = "http://127.0.0.1:3000/settings"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal($("folder-path").value, KNOWN)
  } finally {
    dom.window.close()
  }
})

await check("a project the editor cannot edit says so before the press, not after", async () => {
  const dir = "/Users/someone/Projects/svelte-thing"
  const dom = await mountPage([], {
    [dir]: brokenProject(dir, { hasReact: false, framework: "vite", hostFramework: null }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    $("folder-path").value = dir
    $("folder-path").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    // Both facts arrive with the folder, a full round-trip before the press
    // that used to be the first place either of them was mentioned.
    assert.match($("hint").textContent, /is not a React, Angular or plain HTML project/i)
  } finally {
    dom.window.close()
  }
})

await check("a ready screen says what pressing the button will actually do", async () => {
  const dom = await mountPage([], { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    $("folder-path").value = KNOWN
    $("folder-path").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.match($("hint").textContent, /npm run dev/)
    assert.match($("hint").textContent, /opens the editor/i)
    // The home directory never reaches the browser, so the tilde is the page's.
    assert.doesNotMatch($("hint").textContent, /\/Users\/someone/)
  } finally {
    dom.window.close()
  }
})

/*
 * THE INVERSE, AND IT IS THE HALF THAT KEEPS THE SENTENCE MEANINGFUL.
 *
 * Pressing the button against a server that is already up starts no process, so
 * there is nothing to warn about: the row carries a check, the two boxes carry
 * the address and the folder, and the button says Start editing. The sentence
 * that used to sit here — "Opens Host App at http://127.0.0.1:3000, editing
 * ~/Projects/…" — read the screen back to the person reading it.
 *
 * With silence as the default, the one case that does speak says something by
 * speaking: a command is about to run on this machine.
 */
await check("a running app that was picked needs no sentence about being picked", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("url").value, "http://127.0.0.1:3000")
    assert.equal($("folder-path").value, KNOWN)
    assert.equal($("hint").hidden, true, `the hint is narrating again: ${$("hint").textContent}`)
    // The choice itself is still said out loud, once, where the choosing happened.
    assert.match($("apps-note").textContent, /picked/i)
    // And the how-to-get-a-path help goes with the question it answered: the
    // row click already put a path in the box it sits under.
    assert.equal($("folder-help").hidden, true, "help is captioning a solved problem")
  } finally {
    dom.window.close()
  }
})

await check("a scan that could not run never claims nothing is running", async () => {
  const dom = new JSDOM(startScreenPage(), {
    runScripts: "outside-only",
    url: "http://127.0.0.1:3455/",
  })
  try {
    dom.window.fetch = async (target) => {
      const url = new URL(target, "http://127.0.0.1:3455")
      if (url.pathname === "/api/status") {
        return { ok: true, status: 200, json: async () => ({ ready: false, editing: null, stopped: null }) }
      }
      // The scan itself is what fails here.
      if (url.pathname === "/api/apps") throw new TypeError("Failed to fetch")
      return { ok: false, status: 404, json: async () => null }
    }
    dom.window.eval(CLIENT)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const $ = (id) => dom.window.document.getElementById(id)
    /*
     * "I found nothing" and "I could not look" are different sentences, and the
     * page used to say the first whenever the second was true — sending the
     * user to start an app that may already be up, on a port already taken.
     */
    assert.doesNotMatch($("apps-note").textContent, /no dev server is running/i)
    assert.match($("apps-note").textContent, /could not check/i)
    // And the failure itself names a recovery rather than a browser's phrasing.
    assert.equal($("apps-error").hidden, false)
    assert.match($("apps-error").textContent, /reload this page/i)
    assert.doesNotMatch($("apps-error").textContent, /Failed to fetch/)
  } finally {
    dom.window.close()
  }
})

/*
 * The screen's own type scale, which is deliberately not the chrome's.
 *
 * The card is a full window and the editor is a 240px docked panel, so this
 * surface runs a rung larger on purpose — `--size-body` at 13 against the
 * token's 12, a 15px lede, a 16px address field. That decision is recorded in
 * `start-screen-style.mjs` and these cases exist to hold it to its own terms
 * rather than to undo it: a scale that is deliberately different still has to
 * be internally consistent, and the three failures below were all cases of it
 * not being.
 */
await check("the h1 is not out-sized by the h2 beneath it", async () => {
  const css = startScreenStyle()
  const page = startScreenPage()
  // The markup this is about: `h1.title` for each face, and `h2`s at `.label`
  // and `.progress`. If the page stops spelling it that way the sizes below are
  // measuring nothing, so the shape is asserted before the sizes are.
  assert.match(page, /<h1 class="title"/)
  assert.match(page, /<h2 class="progress"/)

  const step = (rule, property = "font-size") => {
    const block = new RegExp(`(^|\\n)\\${rule} \\{([\\s\\S]*?)\\n\\}`, "m").exec(css)
    assert.ok(block, `no rule for ${rule}`)
    const found = new RegExp(`${property}: var\\((--size-[a-z]+)\\)`).exec(block[2])
    assert.ok(found, `${rule} sets no ${property} from the scale`)
    const declared = new RegExp(`${found[1]}: (?:\\$\\{[^}]+\\}|(\\d+)px)`).exec(css)
    assert.ok(declared, `${found[1]} is not declared in :root`)
    // `--size-label` is interpolated from the token rather than written out, and
    // the token is the chrome's body rung.
    return declared[1] ? Number(declared[1]) : 12
  }

  const title = step(".title")
  const progress = step(".progress")
  assert.ok(
    title >= progress,
    `the h1 title is ${title}px under a ${progress}px h2 — a child heading outsizing its parent`
  )
  // And the label h2s stay clearly subordinate to both, which is the half of the
  // hierarchy that was already right.
  assert.ok(step(".label") < title, "the section labels are not a step below the title")
})

await check("the screen renders text the way the editor it launches does", async () => {
  const css = startScreenStyle()
  /*
   * Smoothing is a PAIR. Only the `-webkit-` half was here, which is the half
   * Chromium and WebKit read — so macOS Firefox kept subpixel antialiasing and
   * drew this card a notch heavier than the editor it starts, in the one
   * situation where a user has both open and can compare them.
   */
  assert.match(css, /-webkit-font-smoothing: antialiased/)
  assert.match(css, /-moz-osx-font-smoothing: grayscale/)
  /*
   * Tabular figures for the port column. Three dev servers up is three
   * `:3000`-shaped numbers in a flex list, and proportional digits gave each
   * row its own width — a column that does not line up.
   */
  assert.match(css, /font-variant-numeric: tabular-nums/)
  // And the controls, which reset `font-variant` via the UA's `font` shorthand
  // and so do not inherit the line above.
  assert.match(css, /:where\(input, textarea, select, button\) \{ font-variant-numeric: inherit; \}/)
})

await check("the screen's leading comes from the same scale as the chrome's", async () => {
  const css = startScreenStyle()
  /*
   * It used to be one literal — a `/1.5` inside `body`'s `font` shorthand — and
   * every other line of text on the screen was leaded by inheriting from it,
   * which meant nothing here could be changed without guessing what depended
   * on it. The roles come from `tokens.type` now, so the two surfaces cannot
   * drift apart on what "body leading" means.
   */
  // The kit's reading leading (body 16/26) and caption leading (12/16), read
  // from the token bundle rather than restated, so a retune moves both.
  assert.match(css, new RegExp(`--leading-body: ${tokens.type.leadingBody};`))
  assert.match(css, new RegExp(`--leading-row: ${tokens.type.leadingRow};`))
  assert.match(css, /font: var\(--weight-body\) var\(--size-body\)\/var\(--leading-body\)/)
  // No bare numeric leading left anywhere: a literal here is the start of the
  // scale coming apart again.
  const literal = css.match(/line-height:\s*[\d.]+/g)
  assert.deepEqual(literal, null, `leading written as a number rather than a role: ${literal}`)
})

await check("the sentences on the screen are punctuated, not typed", async () => {
  const page = startScreenPage()
  /*
   * The screen already curled its quotation marks — `“Copy as Pathname”` in the
   * folder hint — and left every apostrophe straight, so one voice was
   * punctuating two ways in the same paragraph. Possessives are the only
   * apostrophes this page has.
   *
   * Scoped to the rendered markup, not the client script's source, because a
   * straight quote is how JavaScript is written and this is about what a reader
   * sees. The strings the script SHOWS are covered by the same sweep over the
   * template the script is embedded in.
   */
  const rendered = page
    .replace(/<script type="module">[\s\S]*?<\/script>/, "")
    .replace(/<style>[\s\S]*?<\/style>/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
  const straight = rendered.match(/[A-Za-z]'[A-Za-z]/g)
  assert.deepEqual(straight, null, `straight apostrophes in rendered prose: ${straight}`)
  // The quotation marks are curled too. This asserted a possessive apostrophe
  // in a field label for a while; the labels are two words each now and carry
  // none, so the check moved to the one quoted string left on the screen.
  assert.match(rendered, /“Copy as Pathname”/)
  assert.doesNotMatch(rendered, /"Copy as Pathname"/)
  // The ellipsis is the single character, not three periods — already true, and
  // pinned so the two conventions stay one convention.
  assert.doesNotMatch(rendered, /\w\.\.\./)
})

/*
 * WORST-CASE CONTENT, which is where this card was last found to break.
 *
 * These came out of a stress run that rendered the real document against
 * content nobody had tried: twenty dev servers, a 200-character title, a
 * 60-character word with no spaces, a path deep enough to escape the window.
 * Four of the seven breaks it found were content overflow, and none of them was
 * visible in any state the rest of this suite drives.
 *
 * Asserted against the STYLESHEET rather than by measuring a rendered box,
 * because jsdom has no layout — so what these pin is that the defences are
 * declared, and the rendered proof lives in `.demos/break/`.
 */
console.log("\nWorst-case content")

await check("a sentence holding a path cannot push the card off the screen", () => {
  // `#hint` prints `~/Projects/…` and `#folder-help` names package.json. At
  // 320px a deep path escaped the card AND the window, and the page grew a
  // horizontal scrollbar — the one thing a 320px layout may never do.
  const rule = /\.note,\s*\.error\s*\{([^}]*)\}/s.exec(startScreenStyle())
  assert.ok(rule, "the note and error rules are no longer declared together")
  assert.match(rule[1], /overflow-wrap: break-word/)
})

await check("a list of twenty dev servers does not bury the fields below it", () => {
  // Rendered against twenty, the card came out 1,327px with no scroll region,
  // so the two fields and the button — the whole task — were pushed off the
  // bottom by a list that is only a shortcut to filling them in.
  const rule = /\.apps\s*\{([^}]*)\}/s.exec(startScreenStyle())
  assert.ok(rule, ".apps is missing from the stylesheet")
  assert.match(rule[1], /max-height:/)
  assert.match(rule[1], /overflow-y: auto/)
  // And a wheel that reaches the end of it must not scroll the card away.
  assert.match(rule[1], /overscroll-behavior: contain/)
})

await check("losing contact stops the screen promising progress", async () => {
  const dom = new JSDOM(startScreenPage(), {
    runScripts: "outside-only",
    url: "http://127.0.0.1:3455/",
  })
  try {
    let asked = 0
    dom.window.fetch = async (target) => {
      const url = new URL(target, "http://127.0.0.1:3455")
      if (url.pathname === "/api/apps") return { ok: true, status: 200, json: async () => ({ apps: [] }) }
      if (url.pathname === "/api/project") {
        return { ok: true, status: 200, json: async () => ({ project: projectSaid(KNOWN) }) }
      }
      if (url.pathname === "/api/start") return { ok: true, status: 200, json: async () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }) }
      if (url.pathname === "/api/update") return { ok: false, status: 404, json: async () => ({}) }
      // The editor never answers again once the start has been accepted.
      asked += 1
      if (asked > 1) throw new TypeError("Failed to fetch")
      return { ok: true, status: 200, json: async () => ({ ready: false, editing: null, stopped: null }) }
    }
    dom.window.eval(CLIENT)
    await new Promise((resolve) => setTimeout(resolve, 60))
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("url").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    $("folder-path").value = KNOWN
    $("folder-path").dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 400))
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    // Three misses at 500ms apart is when the screen gives up on the wait.
    await new Promise((resolve) => setTimeout(resolve, 2200))

    /*
     * The failure used to be a muted note UNDER a heading still reading
     * "Starting your app…", with the dot still pulsing — the two halves of the
     * screen telling the reader opposite things, and the confident one louder.
     */
    assert.doesNotMatch($("progress-text").textContent, /Starting|Switching/i)
    assert.match($("progress-text").textContent, /lost contact/i)
    assert.ok(
      $("progress").classList.contains("progress--stalled"),
      "the dot goes on promising progress after the screen has given up"
    )
    // And the sentence is where this screen says failures, not in a footnote.
    assert.equal($("stopped").hidden, false)
    assert.equal($("stopped").getAttribute("role"), "alert")
  } finally {
    dom.window.close()
  }
})

await check("the tab shows Dezzi's icon, inline like the style", async () => {
  // The page fetches nothing but its own JSON routes, so the icon rides in the head.
  const link = /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)">/.exec(startScreenPage())
  assert.ok(link, "no inline SVG icon in the head")
  const favicon = fs.readFileSync(new URL("../runtime/favicon.svg", import.meta.url), "utf8")
  assert.equal(Buffer.from(link[1], "base64").toString("utf8"), favicon)
})


console.log("\nUpdates")

/*
 * The real updater (runtime/updater.mjs) over a clone whose git and build
 * commands are answered by a fake, `delay` ms each. The screen is driven with
 * the real thing because the fakes it used to be driven with (an `apply` that
 * jumped straight to "updated", a route that answered "updating" at once) kept
 * a contract the real updater broke, and hid that the press showed nothing.
 */
const { createUpdater } = await import("../runtime/updater.mjs")
function realUpdater({ delay = 20 } = {}) {
  const root = fixture("install")
  fs.mkdirSync(path.join(root, ".git"))
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "dezzi", version: "1.0.0", repository: "https://github.com/o/n.git" }))
  const tip = "b".repeat(40)
  const run = async (_cmd, args) => {
    await new Promise((resolve) => setTimeout(resolve, delay))
    const a = args.join(" ")
    const stdout = a.startsWith("rev-list") ? "5\t0" : a.startsWith("log") ? `${tip}\x1fTokens show their source\x1f2026-01-01` : a.startsWith("symbolic-ref") ? "main"
      : a.startsWith("diff") ? "src/x.ts" : a.startsWith("rev-parse") ? tip : ""
    return { code: 0, stdout, stderr: "" }
  }
  return createUpdater({ root, run, intervalMs: 1e9 })
}
const postJson = (url, body = {}) => fetch(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })
const until = async (test, what, ms = 3000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await test()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

await check("the screen serves the update status, and runs the update then the restart", async () => {
  const updater = realUpdater()
  await updater.check()
  const restarts = []
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, updater, onRestart: (resume) => restarts.push(resume) })
  const dir = fixture("update-resume")
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "shop", scripts: { dev: "vite" }, dependencies: { react: "19" } }))
    const got = await fetch(`${screen.url}/api/update`).then((r) => r.json())
    assert.equal(got.state, "available")
    assert.equal(got.openEditors, 0)

    // A form post from any loopback page must not start an update.
    const form = await fetch(`${screen.url}/api/update/apply`, { method: "POST", body: "x", headers: { "content-type": "text/plain" } })
    assert.equal(form.status, 415)
    assert.equal(updater.status().state, "available")

    screen.resume([{ url: "http://127.0.0.1:5173/cart", projectRoot: dir, devScript: "dev" }, { url: "nonsense", projectRoot: dir }])
    const choice = await screen.nextChoice()
    assert.equal(choice.appPort, 5173)
    assert.equal(choice.devScript, "dev")

    const started = await postJson(`${screen.url}/api/update/apply`)
    assert.equal(started.status, 202)
    const answer = await started.json()
    assert.equal(answer.openEditors, 1)
    await until(() => restarts.length === 1, "the restart")
    assert.deepEqual(restarts, [[{ url: "http://127.0.0.1:5173/cart", projectRoot: dir, devScript: "dev" }]], "the open editor is handed to the restart")
  } finally {
    screen.close()
  }
})

// U1: the 202 carried the state from before the press, the next poll said
// "checking", and the page read both as nothing to show.
await check("the answer to Update, and every poll after it, say updating", async () => {
  const updater = realUpdater({ delay: 30 })
  await updater.check()
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, updater, onRestart: () => {} })
  try {
    const answer = await (await postJson(`${screen.url}/api/update/apply`)).json()
    assert.equal(answer.state, "updating")
    assert.equal(answer.step, "Starting the update")
    const states = []
    while (updater.status().state === "updating") {
      states.push((await fetch(`${screen.url}/api/update`).then((r) => r.json())).state)
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    assert.ok(states.length > 2, `polled ${states.length} times`)
    assert.deepEqual([...new Set(states)].filter((state) => state !== "updated"), ["updating"])
  } finally {
    screen.close()
  }
})

// U2: each press attached its own restart, so two tabs (or a second press)
// restarted twice: two resume files, two replacement supervisors.
await check("two presses, from two tabs, are one update and one restart", async () => {
  const updater = realUpdater()
  await updater.check()
  let restarts = 0
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, updater, onRestart: () => (restarts += 1) })
  try {
    const [a, b] = await Promise.all([postJson(`${screen.url}/api/update/apply`), postJson(`${screen.url}/api/update/apply`)])
    assert.deepEqual([a.status, b.status], [202, 202])
    await until(() => restarts > 0, "the restart")
    await postJson(`${screen.url}/api/update/apply`)
    await new Promise((resolve) => setTimeout(resolve, 900))
    assert.equal(restarts, 1)
  } finally {
    screen.close()
  }
})

// R1: the restart's promise was dropped, so a throw in saving the resume file
// (or stopping the editors) was an unhandled rejection that ended the
// supervisor and every editor with it.
await check("a restart that throws is a sentence on the page, not a crash", async () => {
  for (const onRestart of [
    () => {
      throw new Error("EACCES: permission denied, mkdir '/Users/me/.local/state'")
    },
    async () => {
      throw new Error("EACCES: permission denied, mkdir '/Users/me/.local/state'")
    },
  ]) {
    const unhandled = []
    const listen = (reason) => unhandled.push(reason)
    process.on("unhandledRejection", listen)
    const updater = realUpdater()
    await updater.check()
    const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, updater, onRestart })
    try {
      await postJson(`${screen.url}/api/update/apply`)
      await until(() => updater.status().state === "error", "the failed restart")
      const status = await fetch(`${screen.url}/api/update`).then((r) => r.json())
      assert.equal(status.failed, "update")
      assert.equal(status.error, "Dezzi updated, but could not restart. EACCES: permission denied, mkdir '/Users/me/.local/state'")
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.deepEqual(unhandled, [])
    } finally {
      process.off("unhandledRejection", listen)
      screen.close()
    }
  }
})

await check("a screen started without an updater says so", async () => {
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    assert.deepEqual(await fetch(`${screen.url}/api/update`).then((r) => r.json()), { state: "off" })
    const apply = await fetch(`${screen.url}/api/update/apply`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } })
    assert.equal(apply.status, 404)
    // Nothing asked the server to check on demand, and nothing does now.
    const check = await fetch(`${screen.url}/api/update/check`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } })
    assert.equal(check.status, 404)
  } finally {
    screen.close()
  }
})

const AVAILABLE = {
  state: "available",
  kind: "git",
  running: "a".repeat(40),
  current: { commit: "a".repeat(40), short: "aaaaaaa" },
  latest: { commit: "b".repeat(40), short: "bbbbbbb", subject: "Tokens show their source" },
  behind: 5,
  changes: [
    { commit: "bbbbbbb", subject: "Tokens show their source" },
    { commit: "ccccccc", subject: "Layers scroll sideways" },
    { commit: "ddddddd", subject: "Notes keep their order" },
    { commit: "eeeeeee", subject: "Fourth" },
  ],
  reason: null,
  error: null,
  failed: null,
}

const updateText = (dom) => {
  const $ = (id) => dom.window.document.getElementById(id)
  return {
    shown: !$("update").hidden,
    title: $("update-title-text").textContent,
    changes: [...$("update-changes").children].map((li) => li.textContent),
    note: $("update-note").hidden ? "" : $("update-note").textContent,
    error: $("update-error").hidden ? "" : $("update-error").textContent,
    button: $("update-actions").hidden ? null : $("update-apply").textContent,
  }
}

await check("an available update lists what changed and what the restart touches", async () => {
  const dom = await mountPage([], {}, {}, { "/api/update": () => ({ ...AVAILABLE, openEditors: 2 }) })
  try {
    assert.deepEqual(updateText(dom), {
      shown: true,
      title: "Update available",
      changes: ["Tokens show their source", "Layers scroll sideways", "Notes keep their order", "and 2 more changes"],
      note: "Restarts Dezzi and 2 open editors. Send their changes first.",
      error: "",
      button: "Update and restart",
    })
  } finally {
    dom.window.close()
  }
})

await check("nothing shows while current, unchecked, offline, or without an updater", async () => {
  for (const status of [{ state: "current" }, { state: "idle" }, { state: "off" }, { state: "error", failed: "check", error: "Could not check" }, null]) {
    const dom = await mountPage([], {}, {}, { "/api/update": () => status })
    try {
      assert.equal(updateText(dom).shown, false, JSON.stringify(status))
    } finally {
      dom.window.close()
    }
  }
})

await check("a checkout that cannot update itself says why, with no button", async () => {
  const reason = "This checkout has uncommitted changes. Commit or stash them, then update."
  const dom = await mountPage([], {}, {}, { "/api/update": () => ({ ...AVAILABLE, state: "blocked", reason, openEditors: 0 }) })
  try {
    const shown = updateText(dom)
    assert.equal(shown.note, reason)
    assert.equal(shown.button, null)
  } finally {
    dom.window.close()
  }
})

/*
 * What the real server answers, in order (see "the answer to Update, and every
 * poll after it, say updating" above): the 202 already says "updating", each
 * poll names its step, then "updated", then nothing while it restarts, then a
 * server on another commit.
 */
await check("pressing Update follows the update through the restart, then reloads", async () => {
  let phase = { ...AVAILABLE, openEditors: 0 }
  let down = false
  const dom = await mountPage([], {}, {}, {
    "/api/update": () => {
      if (down) throw new TypeError("Failed to fetch")
      return phase
    },
    "/api/update/apply": () => (phase = { ...AVAILABLE, state: "updating", step: "Starting the update", openEditors: 0 }),
  })
  try {
    assert.match(updateText(dom).note, /^Restarts Dezzi\. It takes about a minute\.$/)
    dom.window.document.getElementById("update-apply").click()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(dom.requests.filter((r) => r.path === "/api/update/apply").map((r) => r.method), ["POST"])
    let shown = updateText(dom)
    assert.equal(shown.title, "Updating Dezzi")
    assert.equal(shown.note, "Starting the update…")
    assert.equal(shown.button, null)

    phase = { ...phase, step: "Installing dependencies" }
    await new Promise((resolve) => setTimeout(resolve, 1100))
    assert.equal(updateText(dom).note, "Installing dependencies…")

    phase = { ...phase, state: "updated", step: null }
    await new Promise((resolve) => setTimeout(resolve, 1100))
    down = true
    await new Promise((resolve) => setTimeout(resolve, 1100))
    shown = updateText(dom)
    assert.equal(shown.title, "Restarting Dezzi")
    assert.equal(shown.note, "This page reloads when Dezzi is back.")
    assert.equal(dom.navigations.length, 0, "no reload while the server is down")

    down = false
    phase = { state: "idle", running: "b".repeat(40), openEditors: 0 }
    await new Promise((resolve) => setTimeout(resolve, 1100))
    assert.equal(dom.navigations.length, 1, "the page reloads once the new server answers")
  } finally {
    dom.window.close()
  }
})

/*
 * B1: "checking" read as nothing to show, so a press that met a check still
 * answering (or the old server's answer from before the press) hid the banner,
 * stopped the follow-up polls, and re-enabled the button for a second press.
 */
await check("from the press on, a check still answering reads as updating, and the button stays pressed", async () => {
  let phase = { ...AVAILABLE, openEditors: 0 }
  const dom = await mountPage([], {}, {}, {
    "/api/update": () => phase,
    // The answer from before the press, as a server that said it late did.
    "/api/update/apply": () => ({ ...AVAILABLE, openEditors: 0 }),
  })
  const polls = () => dom.requests.filter((r) => r.path === "/api/update").length
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("update-apply").click()
    phase = { ...AVAILABLE, state: "checking", openEditors: 0 }
    await new Promise((resolve) => setTimeout(resolve, 50))
    let shown = updateText(dom)
    assert.equal(shown.shown, true, "the banner went away")
    assert.equal(shown.title, "Updating Dezzi")
    assert.equal(shown.note, "Updating…")
    const before = polls()
    await new Promise((resolve) => setTimeout(resolve, 1100))
    assert.ok(polls() > before, "the page stopped following the update")
    assert.equal($("update-apply").disabled, true)

    // A failure ends it: the sentence, and a button that works.
    const error = "The update did not finish. npm ci failed: ENOTFOUND registry.npmjs.org"
    phase = { ...AVAILABLE, state: "error", failed: "update", error, openEditors: 0 }
    await new Promise((resolve) => setTimeout(resolve, 1100))
    shown = updateText(dom)
    assert.equal(shown.error, error)
    assert.equal(shown.button, "Try again")
    assert.equal($("update-apply").disabled, false)
  } finally {
    dom.window.close()
  }
})

await check("a failed update says what failed and offers to try again", async () => {
  const error = "The update did not finish. npm ci failed: ENOTFOUND registry.npmjs.org"
  const dom = await mountPage([], {}, {}, { "/api/update": () => ({ ...AVAILABLE, state: "error", failed: "update", error, openEditors: 0 }) })
  try {
    const shown = updateText(dom)
    assert.equal(shown.error, error)
    assert.equal(shown.button, "Try again")
  } finally {
    dom.window.close()
  }
})

await check("POST /api/update/check returns 200 with fresh status when updater exists", async () => {
  const updater = realUpdater()
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, updater, onRestart: () => {} })
  try {
    const bad = await fetch(`${screen.url}/api/update/check`, { method: "POST", body: "{}", headers: { "content-type": "text/plain" } })
    assert.equal(bad.status, 415)
    const res = await postJson(`${screen.url}/api/update/check`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.state, "available")
    assert.equal(body.openEditors, 0)
  } finally {
    screen.close()
  }
})

await check("Home update banner renders progress bar, View diff link, and notApplied warning", async () => {
  const compareUrl = "https://github.com/phil8-li/dezzi/compare/aaaaaaa...bbbbbbb"
  let phase = { ...AVAILABLE, compareUrl, openEditors: 0 }
  const dom = await mountPage([], {}, {}, {
    "/api/update": () => phase,
    "/api/update/apply": () => (phase = { ...AVAILABLE, state: "updating", step: "Installing dependencies", progress: { step: "Installing dependencies", index: 2, total: 4, percent: 60 }, openEditors: 0 }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("update-diff").hidden, false)
    assert.equal($("update-diff").href, compareUrl)
    assert.equal($("update-progress").hidden, true)

    $("update-apply").click()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal($("update-progress").hidden, false)
    assert.equal($("update-progress-bar").getAttribute("aria-valuenow"), "60")
    assert.equal($("update-progress-fill").style.width, "60%")
    assert.equal($("update-diff").hidden, true)
  } finally {
    dom.window.close()
  }

  const domNotApplied = await mountPage([], {}, {}, {
    "/api/update": () => ({ state: "current", notApplied: { expected: "bbbbbbb", running: "aaaaaaa" }, openEditors: 0 }),
  })
  try {
    const shown = updateText(domNotApplied)
    assert.equal(shown.shown, true)
    assert.equal(shown.title, "Update failed")
    assert.match(shown.error, /Update bbbbbbb did not apply \(still on aaaaaaa\)/)
    assert.equal(shown.button, "Try again")
  } finally {
    domNotApplied.window.close()
  }
})

console.log("\nOne editor per app, through Stop")

/*
 * S1: Stop forgot the editor at once, so Start for the same app before the old
 * process exited replaced nothing: the supervisor started a second editor
 * beside the one still on its way out, moved it to a new pair of ports, and
 * remembered that pair as the app's own.
 */
await check("Start after Stop for one app waits for the old editor to exit, on the same ports", async () => {
  const { runEditors } = await import("../cli.mjs")
  const { EventEmitter } = await import("node:events")
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  const children = []
  let release = () => {}
  const supervisor = runEditors(screen, {
    log: () => {},
    allocatePorts: async ({ taken }) => {
      for (let proxyPort = 3456; ; proxyPort += 2) if (!taken.includes(proxyPort)) return { proxyPort, wsPort: proxyPort + 1 }
    },
    spawnEditor: (argv) => {
      const child = new EventEmitter()
      child.argv = argv
      child.alive = true
      // Exits when the test says, the way a dev server takes its time.
      child.kill = () => {
        release = () => {
          if (!child.alive) return
          child.alive = false
          child.emit("exit", null, "SIGTERM")
        }
      }
      children.push(child)
      return child
    },
  })
  const press = () => postJson(`${screen.url}/api/start`, { url: `http://127.0.0.1:${app.port}`, projectRoot: project, devScript: null }).then((r) => r.json())
  try {
    const first = await press()
    await until(() => children.length === 1, "the first editor")
    children[0].emit("message", { type: "ready", url: "http://127.0.0.1:3456" })
    await postJson(`${screen.url}/api/stop`, { id: first.id })
    const second = await press()
    assert.equal(second.existing, false)
    assert.equal(second.replaced, first.id, "the new editor does not wait for the one stopping")
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(children.length, 1, "two editors ran at once")
    // The stopping one is out of every list, and a tab polling it is told why.
    const status = await fetch(`${screen.url}/api/status`).then((r) => r.json())
    assert.deepEqual(status.editors.map((editor) => editor.id), [second.id])
    assert.match((await fetch(`${screen.url}/api/status?id=${first.id}`).then((r) => r.json())).stopped, /was stopped/)
    release()
    await until(() => children.length === 2, "the second editor")
    const portOf = (argv) => Number(argv[argv.indexOf("--proxy-port") + 1])
    assert.equal(portOf(children[1].argv), 3456, "the app moved to another pair of ports")
  } finally {
    release()
    for (const child of children) child.kill = () => {}
    supervisor.killAll()
    screen.close()
    await supervisor.done
  }
})

console.log("\nThe page's own state")

/*
 * F1: a row's folder answer was adopted whenever it landed. Clicking row A,
 * then row B, with A's answer slower, left B's address beside A's folder, and
 * Start then proxied B while it edited A.
 */
await check("the folder always belongs to the row that is checked, whatever order the answers land in", async () => {
  const ALPHA = "/p/alpha"
  const BETA = "/p/beta"
  const rows = [
    { port: 3000, url: "http://127.0.0.1:3000", title: "Alpha", projectRoot: ALPHA, packageName: "alpha" },
    { port: 3001, url: "http://127.0.0.1:3001", title: "Beta", projectRoot: BETA, packageName: "beta" },
  ]
  const dom = await mountPage(rows, {}, {}, {
    "/api/project": async (url) => {
      const dir = url.searchParams.get("path")
      await new Promise((resolve) => setTimeout(resolve, dir === ALPHA ? 150 : 5))
      return { project: projectSaid(dir) }
    },
  })
  try {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const $ = (id) => dom.window.document.getElementById(id)
    const [alpha, beta] = [...$("apps").querySelectorAll(".app")]
    alpha.click()
    await new Promise((resolve) => setTimeout(resolve, 1))
    beta.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal($("url").value, "http://127.0.0.1:3001")
    assert.equal($("folder-path").value, BETA)
    assert.equal(beta.getAttribute("aria-checked"), "true")
  } finally {
    dom.window.close()
  }
})

// And a click before the screen's own pick lands is the person's choice.
await check("a row clicked before the screen's own pick lands keeps its folder, and no note claims the pick", async () => {
  const ALPHA = "/p/alpha"
  const BETA = "/p/beta"
  const rows = [
    { port: 3000, url: "http://127.0.0.1:3000", title: "Alpha", projectRoot: ALPHA, packageName: "alpha" },
    { port: 3001, url: "http://127.0.0.1:3001", title: "Beta", projectRoot: BETA, packageName: "beta" },
  ]
  const dom = await mountPage(rows, {}, {}, {
    "/api/project": async (url) => {
      const dir = url.searchParams.get("path")
      await new Promise((resolve) => setTimeout(resolve, dir === ALPHA ? 200 : 5))
      return { project: projectSaid(dir) }
    },
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("apps").children[1].click()
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal($("folder-path").value, BETA)
    assert.equal($("url").value, "http://127.0.0.1:3001")
    assert.equal($("apps-note").textContent, "")
  } finally {
    dom.window.close()
  }
})

// P2: the press was only marked busy after the folder lookup it awaits, so a
// second press in that gap started the app twice.
await check("two presses while the folder is still being looked up start once", async () => {
  const dom = await mountPage([], {}, { 3000: projectSaid(KNOWN) }, {
    "/api/app-folder": async (url) => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return { project: projectSaid(KNOWN) }
    },
    "/api/start": () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }),
    "/api/status": (url) => (url.searchParams.get("id") ? { ready: false, editing: null, stopped: null } : { ready: false, editing: null, stopped: null, editors: [] }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("url").value = "http://127.0.0.1:3000"
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    $("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(dom.requests.filter((request) => request.path === "/api/start").length, 1)
    assert.equal($("waiting-stop").hidden, false, "the wait treated its own start as an editor already running")
  } finally {
    dom.window.close()
  }
})

// P1: the lost-contact look was only ever added, so it stayed after the editor
// answered again, and came back on the next wait.
await check("an answer after lost contact clears it, and the next wait starts clean", async () => {
  let down = true
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/start": () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }),
    "/api/status": (url) => {
      if (url.searchParams.get("id")) {
        if (down) throw new TypeError("Failed to fetch")
        return { ready: false, editing: null, stopped: null }
      }
      return { ready: false, editing: null, stopped: null, editors: [] }
    },
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    await pressStart(dom, 1800)
    assert.equal(dom.window.document.querySelector("main").dataset.face, "lost")
    assert.ok($("progress").classList.contains("progress--stalled"))
    down = false
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(dom.window.document.querySelector("main").dataset.face, "waiting")
    assert.equal($("progress").classList.contains("progress--stalled"), false)
    assert.equal($("progress-text").textContent, "Starting the editor…")
    assert.equal($("stopped").hidden, true)

    // Lost again, then Back, then a new Start: that wait is not lost.
    down = true
    await new Promise((resolve) => setTimeout(resolve, 1700))
    assert.equal(dom.window.document.querySelector("main").dataset.face, "lost")
    $("waiting-back").click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    down = false
    await pressStart(dom, 100)
    assert.equal(dom.window.document.querySelector("main").dataset.face, "waiting")
    assert.equal($("progress").classList.contains("progress--stalled"), false)
  } finally {
    dom.window.close()
  }
})

// ── Recent and archived apps (runtime/prototypes.mjs) ───────────────────────

console.log("\nRecent and archived apps: the routes")

const { findPrototype, prototypeKey, rememberPrototype, archivePrototype } = await import("../runtime/prototypes.mjs")
const { registryDir } = await import("../runtime/editor-registry.mjs")

/** A screen whose scan answers `rows()`, under a HOME of its own. */
async function withListedScreen(rows, run) {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  const screen = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    deskNames: () => ({}),
    scan: async () => rows(),
  })
  const get = async () => (await json(`${screen.url}/api/apps`)).body
  const post = (route, body) =>
    json(`${screen.url}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  try {
    await run({ screen, get, post })
  } finally {
    screen.close()
    process.env.HOME = before
  }
}

const listed = (dir, port) => ({ port, url: `http://127.0.0.1:${port}`, title: "Proto", projectRoot: dir, packageName: "fixture-app" })

await check("every listed app carries its prototype key, and an archived one leaves the list", async () => {
  const dir = reactProject()
  await withListedScreen(() => [listed(dir, 3101)], async ({ get, post }) => {
    const first = await get()
    assert.equal(first.apps[0].key, `${dir}|3101`)
    assert.deepEqual(first.recent, [])
    assert.deepEqual(first.archived, [])

    // Running, never edited: archiving it is the first thing anyone did to it.
    const archived = await post("/api/prototypes/archive", { key: `${dir}|3101` })
    assert.equal(archived.status, 200)
    // Still answering on its port, so the answer says so, as the archived row
    // does: a tab's menu toasts it (desk), having no row to show it in.
    assert.deepEqual(archived.body, { ok: true, key: `${dir}|3101`, name: path.basename(dir), stopped: false, editor: null, running: true })

    const after = await get()
    assert.deepEqual(after.apps, [], "an archived app is still on the running list")
    assert.equal(after.archived.length, 1)
    const row = after.archived[0]
    assert.deepEqual(Object.keys(row).sort(), [
      "archivedAt", "branch", "commands", "devScript", "givenName", "key", "lastUsedAt", "name", "packageName", "port", "projectRoot", "running", "starting", "url",
    ])
    // Still answering on its port: the archive did not stop it.
    assert.equal(row.running, true)
    assert.equal(row.name, path.basename(dir))
    assert.equal(row.port, 3101)
    assert.equal(typeof row.archivedAt, "number")

    const restored = await post("/api/prototypes/restore", { key: `${dir}|3101` })
    assert.equal(restored.status, 200)
    assert.equal(restored.body.started, null)
    assert.equal((await get()).apps.length, 1)
  })
})

await check("Recent is what was edited and is not running, newest first", async () => {
  const running = reactProject()
  const older = reactProject()
  const newer = reactProject()
  const gone = reactProject()
  const sharesPort = reactProject()
  await withListedScreen(() => [listed(running, 3101)], async ({ get, post }) => {
    rememberPrototype({ projectRoot: running, appPort: 3101, usedAt: 4000 })
    rememberPrototype({ projectRoot: older, appPort: 3102, devScript: "dev", usedAt: 1000 })
    rememberPrototype({ projectRoot: newer, appPort: 3103, usedAt: 2000 })
    rememberPrototype({ projectRoot: gone, appPort: 3104, usedAt: 3000 })
    // Another folder's app answers on this one's port now.
    rememberPrototype({ projectRoot: sharesPort, appPort: 3101, usedAt: 5000 })
    fs.rmSync(gone, { recursive: true, force: true })
    const answer = await get()
    assert.deepEqual(answer.recent.map((row) => row.projectRoot), [newer, older])
    assert.equal(answer.recent[1].devScript, "dev")
    assert.equal(answer.recent[1].url, "http://127.0.0.1:3102")
    assert.equal(answer.recent[1].archivedAt, null)

    // A folder that is gone stays in the file, and says so once archived.
    assert.ok(findPrototype(`${gone}|3104`))
    await post("/api/prototypes/archive", { key: `${gone}|3104` })
    const [missing] = (await get()).archived
    assert.equal(missing.projectRoot, gone)
    assert.equal(missing.missing, true)
  })
})

await check("archiving an app whose editor this screen started stops it, and the undo starts it with its dev script", async () => {
  const dir = reactProject()
  await withListedScreen(() => [], async ({ screen, post }) => {
    const started = await post("/api/start", { url: "http://127.0.0.1:3105/pricing", projectRoot: dir, devScript: "dev" })
    assert.equal(started.status, 200)
    const choice = await screen.nextChoice()
    screen.reportReady("http://127.0.0.1:3470", null, choice.id)

    const archived = await post("/api/prototypes/archive", { key: prototypeKey(dir, 3105) })
    assert.equal(archived.body.stopped, true)
    assert.equal(archived.body.running, false, "an app whose editor and dev server this screen stops was said to run on")
    assert.deepEqual(archived.body.editor, { url: "http://127.0.0.1:3105/pricing", projectRoot: dir })
    assert.deepEqual(await screen.nextStop(), { id: choice.id })
    assert.deepEqual((await json(`${screen.url}/api/status`)).body.editors, [])

    const undone = await post("/api/prototypes/restore", { key: prototypeKey(dir, 3105), reopen: archived.body.editor })
    assert.equal(undone.status, 200)
    assert.ok(undone.body.started.id)
    const again = await screen.nextChoice()
    assert.equal(again.appPort, 3105)
    assert.equal(again.devScript, "dev", "the undo started the app without the script it was started with")
    assert.equal(findPrototype(prototypeKey(dir, 3105)).archivedAt, null)
  })
})

/*
 * Round 6 review S1: the archive cleared the scan it had and ran a whole new
 * one before it answered, so one slow dev server held the answer for seconds,
 * past the desk's wait, and the tab said "Could not archive" for an archive
 * that happened. A slow scan now leaves `running` unknown (null); a fresh one
 * still answers it at once.
 */
await check("an archive answers within a second behind a slow scan, saying running is unknown; a fresh scan still says it", async () => {
  const dir = reactProject()
  let slowScan = true
  const rows = () => new Promise((resolve) => setTimeout(() => resolve([listed(dir, 3109)]), slowScan ? 2000 : 0))
  await withListedScreen(rows, async ({ get, post }) => {
    rememberPrototype({ projectRoot: dir, appPort: 3109, usedAt: 1000 })
    const started = Date.now()
    const archived = await post("/api/prototypes/archive", { key: `${dir}|3109` })
    const took = Date.now() - started
    assert.equal(archived.status, 200)
    assert.ok(took < 1500, `the archive waited ${took} ms for the scan`)
    assert.equal(archived.body.running, null, "a scan that had not answered was taken as an answer")
    // Restored, then archived again right after a list: that scan answers.
    assert.equal((await post("/api/prototypes/restore", { key: `${dir}|3109` })).status, 200)
    slowScan = false
    await new Promise((resolve) => setTimeout(resolve, 2100))
    await get()
    slowScan = true
    const again = Date.now()
    const second = await post("/api/prototypes/archive", { key: `${dir}|3109` })
    assert.ok(Date.now() - again < 500, "an archive with a fresh scan at hand waited for a new one")
    assert.equal(second.body.running, true)
  })
})

await check("a start of an archived app restores it", async () => {
  const dir = reactProject()
  await withListedScreen(() => [], async ({ screen, post }) => {
    const key = rememberPrototype({ projectRoot: dir, appPort: 3106, usedAt: 1000 }).key
    archivePrototype(key, null, { at: 2000 })
    assert.equal((await post("/api/start", { url: "http://127.0.0.1:3106", projectRoot: dir, devScript: null })).status, 200)
    await screen.nextChoice()
    assert.equal(findPrototype(key).archivedAt, null)
  })
})

await check("an editor started in a terminal is remembered; archived, it runs on out of the list until started again", async () => {
  const dir = reactProject()
  await withListedScreen(() => [listed(dir, 3107)], async ({ get, post }) => {
    const entry = (startedAt) => {
      fs.mkdirSync(registryDir(), { recursive: true })
      fs.writeFileSync(
        path.join(registryDir(), "3480.json"),
        JSON.stringify({ proxyPort: 3480, wsPort: 3481, appPort: 3107, appUrl: "http://127.0.0.1:3107", projectRoot: dir, packageName: "fixture-app", url: "http://127.0.0.1:3480", apiPrefix: "/__dezzi", pid: process.pid, startedAt })
      )
    }
    entry(Date.now() - 10_000)
    const first = await get()
    assert.ok(findPrototype(`${dir}|3107`), "an editor in the registry was not remembered")
    assert.equal(first.apps[0].editor.id, null)

    const archived = await post("/api/prototypes/archive", { key: `${dir}|3107` })
    assert.equal(archived.body.stopped, false, "an editor this screen did not start was reported stopped")
    // Journey b: a tab's menu has no archived row to say it in, so the answer does.
    assert.equal(archived.body.running, true, "the archive's answer does not say the app runs on")
    const away = await get()
    assert.deepEqual(away.apps, [])
    assert.equal(away.archived[0].running, true, "the archived row does not say it still runs (O5)")

    // Started again from the terminal: a use, so it is back.
    entry(Date.now() + 1000)
    const back = await get()
    assert.equal(back.apps.length, 1)
    assert.deepEqual(back.archived, [])
  })
})

await check("archiving an app whose editor was killed outright stops the dev server Dezzi started, and leaves one the designer started (4.3)", async () => {
  const { spawn } = await import("node:child_process")
  const dir = reactProject()
  const idle = (label) => spawn(process.execPath, ["-e", `setInterval(() => {}, 1000) // ${label}`], { detached: true, stdio: "ignore" })
  const ours = idle("dezzi-started")
  const theirs = idle("designer-started")
  const startedAt = Date.now()
  const gone = (pid) => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }
  try {
    await new Promise((resolve) => setTimeout(resolve, 200))
    await withListedScreen(() => [], async ({ post }) => {
      rememberPrototype({ projectRoot: dir, appPort: 3109, appUrl: "http://127.0.0.1:3109", packageName: "fixture-app" })
      // The editor's entry as a SIGKILL leaves it: a dead pid, and the group it started.
      fs.mkdirSync(registryDir(), { recursive: true })
      const dead = 2 ** 30
      fs.writeFileSync(
        path.join(registryDir(), "3490.json"),
        JSON.stringify({ proxyPort: 3490, wsPort: 3491, appPort: 3109, appUrl: "http://127.0.0.1:3109", projectRoot: dir, pid: dead, startedAt, devServer: { pgid: ours.pid, script: "dev", startedAt } })
      )
      // A record that names the designer's process but a start it never had: a reused pid.
      fs.writeFileSync(
        path.join(registryDir(), "3492.json"),
        JSON.stringify({ proxyPort: 3492, wsPort: 3493, appPort: 3109, appUrl: "http://127.0.0.1:3109", projectRoot: dir, pid: dead, startedAt, devServer: { pgid: theirs.pid, script: "dev", startedAt: startedAt - 3_600_000 } })
      )
      const archived = await post("/api/prototypes/archive", { key: prototypeKey(dir, 3109) })
      assert.equal(archived.status, 200)
      const deadline = Date.now() + 5000
      while (!gone(ours.pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(gone(ours.pid), true, "the dev server Dezzi started is still running")
      assert.equal(gone(theirs.pid), false, "a process whose start does not match the record was signalled")
    })
  } finally {
    for (const child of [ours, theirs]) {
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        /* already gone */
      }
    }
  }
})

await check("archiving an app whose editor and dev server this screen started never says it still runs in a terminal (review M4)", async () => {
  const dir = reactProject()
  let up = true
  await withListedScreen(() => (up ? [listed(dir, 3111)] : []), async ({ screen, get, post }) => {
    assert.equal((await post("/api/start", { url: "http://127.0.0.1:3111", projectRoot: dir, devScript: "dev" })).status, 200)
    const choice = await screen.nextChoice()
    screen.reportReady("http://127.0.0.1:3472", null, choice.id)
    assert.equal((await get()).apps.length, 1, "the scan is kept for a few seconds from here")
    const archived = await post("/api/prototypes/archive", { key: prototypeKey(dir, 3111) })
    assert.equal(archived.body.stopped, true)
    // Still stopping, and its dev server still answering for a moment.
    const stopping = await get()
    assert.equal(stopping.archived[0].running, undefined, "an app this screen is stopping was said to run in a terminal")
    // Gone, and the dev server with it: the scan from before the stop is not reused.
    up = false
    screen.reportStopped("stopped", choice.id)
    assert.equal((await get()).archived[0].running, undefined)
  })
})

await check("an editor stopped while fifty others end still drops its token when it exits (review m2)", async () => {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, deskNames: () => ({}), scan: async () => [], mcp: { file: path.join(process.env.HOME, "mcp.json"), port: await freePort() } })
  const post = (route, body) => json(`${screen.url}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  try {
    const dir = reactProject()
    assert.equal((await post("/api/start", { url: "http://127.0.0.1:3200", projectRoot: dir, devScript: null })).status, 200)
    const slow = await screen.nextChoice()
    const token = screen.editorToken(slow)
    assert.equal((await post("/api/stop", { id: slow.id })).status, 200)
    for (let index = 1; index <= 50; index += 1) {
      assert.equal((await post("/api/start", { url: `http://127.0.0.1:${3200 + index}`, projectRoot: dir, devScript: null })).status, 200)
      screen.reportStopped("crashed", (await screen.nextChoice()).id)
    }
    screen.reportStopped("stopped", slow.id)
    const status = await fetch(`${screen.url}/api/mcp`, { headers: { "x-dezzi-token": token } })
    assert.equal(status.status, 403, "the slow editor's token outlived it")
  } finally {
    screen.close()
    process.env.HOME = before
  }
})

await check("a static page on a shared plain-text-root server leaves Running apps once stopped and is not marked Still running when archived", async () => {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  const siteDir = fixture("one-pager")
  fs.writeFileSync(path.join(siteDir, "index.html"), "<!doctype html><title>One Pager</title><main>Hello</main>\n")
  const staticServer = http.createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
      res.end("html-links: /p/<path>\n")
      return
    }
    if (req.url === "/p/one-pager/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(fs.readFileSync(path.join(siteDir, "index.html"), "utf8"))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve))
  const staticPort = staticServer.address().port
  const screen = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    deskNames: () => ({}),
    // `staticServer` runs in this test process; omit own-process filtering so
    // `scanLocalApps` treats it as an external shared static server.
    scan: (options) => scanLocalApps({ ...options, discover: null }),
  })
  const get = async () => (await json(`${screen.url}/api/apps`)).body
  const post = (route, body) => json(`${screen.url}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  try {
    const start = await post("/api/start", { url: `http://127.0.0.1:${staticPort}/p/one-pager/index.html#connect`, projectRoot: siteDir, devScript: null })
    assert.equal(start.status, 200)
    const choice = await screen.nextChoice()
    screen.reportReady("http://localhost:3999", { appUrl: `http://127.0.0.1:${staticPort}`, projectRoot: siteDir, packageName: null }, choice.id)

    const live = await get()
    assert.equal(live.apps.some((app) => app.port === staticPort && app.projectRoot === siteDir), true, "active editor on shared static server was not listed")

    assert.equal((await post("/api/stop", { id: choice.id })).status, 200)
    screen.reportStopped("stopped", choice.id)

    const stopped = await get()
    assert.equal(stopped.apps.some((app) => app.port === staticPort), false, "stopped static page stayed under Running apps")
    assert.equal(stopped.recent.some((app) => app.port === staticPort && app.projectRoot === siteDir), true, "stopped static page did not move to Recent")

    const archived = await post("/api/prototypes/archive", { key: prototypeKey(siteDir, staticPort) })
    assert.equal(archived.status, 200)
    assert.equal(archived.body.running, false, "archived static page on shared server was reported Still running")
    const afterArchive = await get()
    assert.equal(afterArchive.archived[0].running, undefined, "archived static row showed Still running")
  } finally {
    screen.close()
    await new Promise((resolve) => staticServer.close(resolve))
    process.env.HOME = before
  }
})

await check("an unknown key is a 404 with a sentence, and the routes take JSON only", async () => {
  await withListedScreen(() => [], async ({ screen, post }) => {
    for (const route of ["/api/prototypes/archive", "/api/prototypes/restore"]) {
      const unknown = await post(route, { key: "/nowhere|1" })
      assert.equal(unknown.status, 404)
      assert.match(unknown.body.error, /^[A-Z].+\.$/)
      const plain = await fetch(`${screen.url}${route}`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })
      assert.equal(plain.status, 415)
      assert.equal((await fetch(`${screen.url}${route}`)).status, 405)
    }
  })
})

console.log("\nRecent and archived apps: the page")

const keyed = ROWS.map((row) => ({ ...row, key: `${row.projectRoot ?? ""}|${row.port}` }))
const recentRow = (index, extra = {}) => ({
  key: `/p/proto-${index}|${3200 + index}`,
  projectRoot: `/p/proto-${index}`,
  port: 3200 + index,
  url: `http://127.0.0.1:${3200 + index}`,
  name: `proto-${index}`,
  givenName: null,
  packageName: `proto-${index}`,
  devScript: null,
  lastUsedAt: 100 - index,
  archivedAt: null,
  ...extra,
})
const ARCHIVED_ROW = { ...recentRow(9), key: "/p/old|3301", projectRoot: "/p/old", port: 3301, name: "old", givenName: "Old · main", archivedAt: 5, missing: true }

await check("stopped recent apps combine into the same container as running apps, with no Archived section", async () => {
  const recent = Array.from({ length: 8 }, (_, index) => recentRow(index))
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN), "/p/proto-0": projectSaid("/p/proto-0") }, {}, {
    "/api/apps": () => ({ apps: keyed, recent, archived: [ARCHIVED_ROW] }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    assert.equal($("recent-section"), null, "separate recent section stayed")
    assert.equal($("recent"), null, "separate recent container stayed")
    assert.equal($("archived-section"), null, "Archived apps section stayed")
    assert.equal($("archived-toggle"), null, "Archived apps disclosure stayed")
    assert.equal($("apps").getAttribute("role"), "radiogroup")
    const items = [...$("apps").children]
    assert.equal(items.length, keyed.length + recent.length)
    assert.equal(items[0].dataset.kind, "running")
    assert.equal(items[0].querySelector(".app-idle"), null)
    const firstRecent = items[keyed.length]
    assert.equal(firstRecent.dataset.kind, "recent")
    assert.equal(firstRecent.querySelector(".app-name").textContent, "proto-0")
    assert.equal(firstRecent.querySelector(".app-idle").textContent, "Stopped")
    assert.equal(firstRecent.querySelector(".app-port").parentElement, firstRecent.querySelector(".app"), "the port left the row's box")
    assert.equal(firstRecent.querySelector(".app").getAttribute("role"), "radio")
    // One choice across the combined list.
    assert.equal(dom.window.document.querySelectorAll('#form [aria-checked="true"]').length, 1)
    // ArrowDown walks cleanly from the last running row into the first stopped recent row.
    const lastRunning = items[keyed.length - 1].querySelector(".app")
    lastRunning.focus()
    lastRunning.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    assert.equal(dom.window.document.activeElement, firstRecent.querySelector(".app"))
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    dom.window.close()
  }
})

await check("each row has one More button, named for its app, that opens a menu with Archive", async () => {
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": () => ({ apps: keyed, recent: [recentRow(0)], archived: [] }),
  })
  try {
    const { document, KeyboardEvent } = dom.window
    const $ = (id) => document.getElementById(id)
    const items = [...document.querySelectorAll(".app-item")]
    assert.equal(items.length, 3)
    for (const item of items) assert.equal(item.querySelectorAll(".app-more").length, 1)
    const more = items[0].querySelector(".app-more")
    assert.equal(more.getAttribute("aria-label"), "More actions for host app")
    assert.equal(more.getAttribute("aria-haspopup"), "menu")
    assert.equal(more.tabIndex, 0, "the More button is not a Tab stop")
    assert.equal(items[2].querySelector(".app-more").getAttribute("aria-label"), "More actions for proto-0")

    more.click()
    assert.equal($("row-menu").hidden, false)
    assert.equal(more.getAttribute("aria-expanded"), "true")
    const menuItems = [...$("row-menu").querySelectorAll('[role="menuitem"]')]
    assert.deepEqual(menuItems.map((i) => i.textContent), ["Rename app", "Archive branch", "Harness commands…"])
    assert.equal(document.activeElement, menuItems[0])
    // Opening the menu chose nothing.
    assert.equal($("url").value, "http://127.0.0.1:3000")

    menuItems[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    assert.equal($("row-menu").hidden, true)
    assert.equal(more.getAttribute("aria-expanded"), "false")
    assert.equal(document.activeElement, more)

    more.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    assert.equal($("row-menu").hidden, false)
    document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }))
    assert.equal($("row-menu").hidden, true, "a press outside left the menu open")

    // A stopped recent row includes Start server first.
    items[2].querySelector(".app-more").click()
    assert.deepEqual(
      [...$("row-menu").querySelectorAll('[role="menuitem"]')].map((i) => i.textContent),
      ["Start server", "Rename app", "Archive branch", "Harness commands…"]
    )
    document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }))

    // An app whose folder nobody knows is not a prototype: actions stay, disabled.
    items[1].querySelector(".app-more").click()
    for (const item of $("row-menu").querySelectorAll('[role="menuitem"]')) {
      assert.equal(item.getAttribute("aria-disabled"), "true")
    }
  } finally {
    dom.window.close()
  }
})

await check("Archive acts at once, moves the choice on, and its toast's Undo starts the stopped editor again", async () => {
  let archivedNow = false
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": () => (archivedNow ? { apps: keyed.slice(1), recent: [], archived: [{ ...keyed[0], archivedAt: 7 }] } : { apps: keyed, recent: [], archived: [] }),
    "/api/prototypes/archive": (_url, body) => {
      archivedNow = true
      return { ok: true, key: body.key, name: "host app", stopped: true, editor: { url: "http://127.0.0.1:3000/pricing", projectRoot: KNOWN } }
    },
    "/api/prototypes/restore": (_url, body) => {
      archivedNow = false
      return { ok: true, key: body.key, name: "host app", started: { ok: true, id: "e5" } }
    },
  })
  try {
    const { document, KeyboardEvent } = dom.window
    const $ = (id) => document.getElementById(id)
    assert.equal($("apps").querySelector('[aria-checked="true"]').dataset.port, "3000")
    $("apps").children[0].querySelector(".app-more").click()
    $("row-menu").querySelector('[data-action="archive"]').click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(dom.requests.find((request) => request.path === "/api/prototypes/archive").body, { key: `${KNOWN}|3000` })
    assert.deepEqual([...$("apps").children].map((item) => item.dataset.port), ["3001"])
    assert.equal($("apps").querySelector('[aria-checked="true"]').dataset.port, "3001", "the choice stayed on an archived app")
    assert.equal($("url").value, "http://127.0.0.1:3001")
    assert.equal(document.activeElement, $("apps").children[0].querySelector(".app-more"))

    assert.equal($("toast").getAttribute("role"), "status")
    assert.equal($("toast").querySelector(".toast-text").textContent, "Archived host app.")
    const undo = $("toast").querySelector("button")
    assert.equal(undo.textContent, "Undo")
    undo.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(dom.requests.find((request) => request.path === "/api/prototypes/restore").body, {
      key: `${KNOWN}|3000`,
      reopen: { url: "http://127.0.0.1:3000/pricing", projectRoot: KNOWN },
    })
    assert.equal($("toast").querySelector(".toast-text").textContent, "Restored host app.")
    assert.equal($("toast").querySelector("button"), null, "a restore offered an undo")
    assert.equal($("apps").children.length, 2)

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    assert.equal($("toast").children.length, 0, "Escape left the toast up")
  } finally {
    dom.window.close()
  }
})

await check("archiving a row keeps focus on the next row's More and keeps the Undo toast across refresh", async () => {
  let archivedNow = false
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": () => (archivedNow
      ? { apps: keyed.slice(1), recent: [], archived: [{ ...keyed[0], archivedAt: 7, running: true }] }
      : { apps: keyed, recent: [], archived: [] }),
    "/api/prototypes/archive": (_url, body) => {
      archivedNow = true
      return { ok: true, key: body.key, name: "host app", stopped: false, editor: null }
    },
  })
  try {
    const { document } = dom.window
    const $ = (id) => document.getElementById(id)
    $("apps").children[0].querySelector(".app-more").click()
    $("row-menu").querySelector('[data-action="archive"]').click()
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal($("archived-section"), null)
    assert.equal(document.activeElement, $("apps").children[0].querySelector(".app-more"), "the refresh took focus off the next row's More")
    assert.equal($("toast").querySelector(".toast-text").textContent, "Archived host app.", "the refresh dropped the toast")
  } finally {
    dom.window.close()
  }
})

await check("a recent row is chosen like a running one, and Start editing starts its dev server with its script", async () => {
  const proto = { ...recentRow(1), devScript: "start" }
  const said = { ...projectSaid("/p/proto-1"), devScripts: ["dev", "start"] }
  const dom = await mountPage([], { "/p/proto-1": said }, {}, {
    "/api/apps": () => ({ apps: [], recent: [proto], archived: [] }),
    "/api/start": () => ({ ok: true, id: "e7", existing: false, replaced: null, url: null }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    // Nothing is picked for you when nothing runs: a pick here would arm a dev server.
    assert.equal($("url").value, "")
    assert.equal($("apps-note").textContent, "")
    assert.ok($("form").classList.contains("has-apps"))
    $("apps").children[0].click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal($("url").value, "http://127.0.0.1:3201")
    assert.equal($("folder-path").value, "/p/proto-1")
    assert.equal($("apps").querySelector(".app").getAttribute("aria-checked"), "true")
    assert.equal($("hint").textContent, "Runs npm run start, then opens the editor.")
    await pressStart(dom, 80)
    const start = dom.requests.find((request) => request.path === "/api/start")
    assert.deepEqual(start.body, { url: "http://127.0.0.1:3201", projectRoot: "/p/proto-1", devScript: "start" })
    assert.equal($("progress-text").textContent, "Starting your app…")
  } finally {
    dom.window.close()
  }
})

await check("a plain HTML recent row whose static server already answers starts with no dev script", async () => {
  const htmlProto = { ...recentRow(2), port: 4099, url: "http://127.0.0.1:4099", projectRoot: "/p/one-pager", name: "one-pager", devScript: null, key: "/p/one-pager|4099" }
  const htmlSaid = brokenProject("/p/one-pager", { hasPackageJson: false, packageName: null, devScripts: [], hasReact: false, framework: "html", hostFramework: "html" })
  const dom = await mountPage([], { "/p/one-pager": htmlSaid }, {}, {
    "/api/apps": () => ({ apps: [], recent: [htmlProto], archived: [] }),
    "/api/app-folder": () => ({ project: null, running: true }),
    "/api/start": () => ({ ok: true, id: "e8", existing: false, replaced: null, url: null }),
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    $("apps").children[0].click()
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal($("url").value, "http://127.0.0.1:4099")
    assert.equal($("folder-path").value, "/p/one-pager")
    assert.equal($("hint").textContent, "")
    await pressStart(dom, 80)
    const start = dom.requests.find((request) => request.path === "/api/start")
    assert.deepEqual(start.body, { url: "http://127.0.0.1:4099", projectRoot: "/p/one-pager", devScript: null })
  } finally {
    dom.window.close()
  }
})

/*
 * An archive from a tab's menu happens in the desk. Home in the same window
 * kept the app under Running apps until it acted itself, while the server
 * already listed it as archived (and still running). The desk now says so,
 * and a Home tab coming back to the front asks too, at most every 1.5 s.
 */
await check("Home's lists follow an archive done in the desk, and a Home tab coming back asks again", async () => {
  let archivedNow = false
  let slow = 0
  const sent = []
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": async () => {
      if (slow) await new Promise((resolve) => setTimeout(resolve, slow))
      return archivedNow ? { apps: keyed.slice(1), recent: [], archived: [{ ...keyed[0], archivedAt: 7, running: true }] } : { apps: keyed, recent: [], archived: [] }
    },
  }, deskFrame(sent))
  try {
    const { window } = dom
    const $ = (id) => window.document.getElementById(id)
    const ports = () => [...$("apps").children].map((item) => item.dataset.port)
    const asked = () => dom.requests.filter((request) => request.path === "/api/apps").length
    const settle = () => new Promise((resolve) => setTimeout(resolve, 40))
    assert.deepEqual(ports(), ["3000", "3001"])
    archivedNow = true
    // From anywhere but the desk, nothing is asked.
    const said = (origin) => window.dispatchEvent(new window.MessageEvent("message", { data: { type: "dezzi-desk:apps" }, origin }))
    const first = asked()
    said("http://localhost:9999")
    await settle()
    assert.equal(asked(), first, "a message from another origin refreshed the lists")
    said(DESK)
    await settle()
    assert.deepEqual(ports(), ["3001"], "the app archived in the desk is still listed")

    // Back to the front: one ask per 1.5 s, however many focus events come.
    archivedNow = false
    const before = asked()
    window.dispatchEvent(new window.Event("focus"))
    await settle()
    assert.equal(asked(), before, "a focus right after a refresh asked again")
    await new Promise((resolve) => setTimeout(resolve, 1500))
    window.dispatchEvent(new window.Event("focus"))
    window.dispatchEvent(new window.Event("focus"))
    window.document.dispatchEvent(new window.Event("visibilitychange"))
    await settle()
    assert.equal(asked(), before + 1)
    assert.deepEqual(ports(), ["3000", "3001"], "an Undo done in the desk did not bring the app back")

    // A row's menu keeps its row: no refresh while it is open, nor one that
    // was out when it opened (a click into the frame focuses it first).
    archivedNow = true
    const more = $("apps").children[0].querySelector(".app-more")
    more.click()
    said(DESK)
    await settle()
    assert.deepEqual(ports(), ["3000", "3001"], "the lists changed under an open menu")
    assert.equal($("row-menu").hidden, false)
    more.click()
    assert.equal($("row-menu").hidden, true)
    slow = 60
    said(DESK)
    more.click()
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.deepEqual(ports(), ["3000", "3001"], "an answer that landed under an open menu was taken")
    assert.equal($("row-menu").hidden, false)
  } finally {
    dom.window.close()
  }
})

/*
 * Journey b: in the Mac app the desk draws its own toasts at the same foot of
 * the window, and the desk's drew over Home's, 35 px apart. The newer one
 * replaces the older: Home tells the desk when it shows one, and drops its
 * own when the desk says it shows one.
 */
await check("in the Mac app, Home and the desk show one toast between them: the newer replaces the older", async () => {
  const sent = []
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": () => ({ apps: keyed, recent: [], archived: [] }),
    "/api/prototypes/archive": (_url, body) => ({ ok: true, key: body.key, name: "host app", stopped: false, editor: null, running: false }),
  }, deskFrame(sent))
  try {
    const { window } = dom
    const $ = (id) => window.document.getElementById(id)
    $("apps").children[0].querySelector(".app-more").click()
    ;[...$("row-menu").children].find((item) => item.textContent === "Archive branch").click()
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal($("toast").querySelector(".toast-text").textContent, "Archived host app.")
    const told = sent.filter((entry) => entry.message.type === "dezzi-desk:toast")
    assert.equal(told.length, 1, "the desk was not told Home shows a toast")
    assert.equal(told[0].target, DESK)
    // When it showed, so the desk can tell which of two is newer (round 6 review S2).
    const { shownAt } = told[0].message
    assert.ok(Number.isFinite(shownAt), "Home's message does not say when its toast showed")
    assert.equal(told[0].message.action, true, "Home did not say its toast carries an Undo")
    const said = (data, origin = DESK) => window.dispatchEvent(new window.MessageEvent("message", { data: { type: "dezzi-desk:toast", ...data }, origin }))
    said({ shownAt: shownAt + 50 }, "http://localhost:9999")
    assert.ok($("toast").firstChild, "a message from another origin dropped Home's toast")
    // The desk's toast showed before Home's, and its message crossed Home's:
    // Home's is the newer one and stays, and Home answers once so the desk
    // drops its own (review S2: crossing messages dropped both).
    said({ shownAt: shownAt - 50, action: true })
    assert.ok($("toast").firstChild, "an older desk toast dropped Home's newer one")
    const replies = sent.filter((entry) => entry.message.type === "dezzi-desk:toast" && entry.message.reply === true)
    assert.equal(replies.length, 1, "Home did not answer for the toast it kept")
    assert.equal(replies[0].message.shownAt, shownAt)
    // An answer is never answered: no loop.
    said({ shownAt: shownAt - 40, action: true, reply: true })
    assert.equal(sent.filter((entry) => entry.message.reply === true).length, 1, "Home answered an answer")
    // A newer desk toast with nothing to press does not take the Undo's place (m4).
    said({ shownAt: shownAt + 30, action: false })
    assert.ok($("toast").firstChild, "a newer plain desk toast dropped Home's Undo")
    said({ shownAt: shownAt + 50, action: true })
    assert.equal($("toast").children.length, 0, "Home's toast stayed under the desk's newer one")
  } finally {
    dom.window.close()
  }
})

/*
 * Round 6 re-review N1: Home set its hold for the desk's Undo on every message
 * with an action, before it knew whose toast stayed, and an Undo that lost
 * quietly never said "gone". So the desk's Undo, then a newer Undo on Home,
 * then Home's Undo pressed: "Restored …" waited behind a toast already gone.
 */
await check("in the Mac app, a hold for the desk's Undo never outlives it: Restored shows at once, and a plain toast after crossing Undos", async () => {
  const sent = []
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": () => ({ apps: keyed, recent: [], archived: [] }),
    "/api/prototypes/archive": (_url, body) => ({ ok: true, key: body.key, name: "host app", stopped: false, editor: null, running: false }),
    "/api/prototypes/restore": (_url, body) => ({ ok: true, key: body.key, name: "host app" }),
  }, deskFrame(sent))
  try {
    const { window } = dom
    const $ = (id) => window.document.getElementById(id)
    const said = (data) => window.dispatchEvent(new window.MessageEvent("message", { data: { type: "dezzi-desk:toast", ...data }, origin: DESK }))
    const text = () => $("toast").querySelector(".toast-text")?.textContent
    const archiveFirst = async () => {
      $("apps").children[0].querySelector(".app-more").click()
      ;[...$("row-menu").children].find((item) => item.textContent === "Archive branch").click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    // 1. The desk's Undo is up (it archived a tab), and Home has no toast.
    said({ shownAt: Date.now(), action: true })
    // Within its six seconds, Home archives an app: Home's newer Undo stays.
    await archiveFirst()
    assert.equal(text(), "Archived host app.")
    // Pressing Home's Undo shows what it did at once, not behind a hold.
    $("toast").querySelector("button").click()
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(text(), "Restored host app.", "Restored waited behind the desk's Undo that Home's newer Undo replaced")
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    // 2. Crossing Undos: Home's shows, then the desk's older one arrives.
    // Home's stays, and a plain toast after it shows. This frame's monotonic
    // clock lags the wall clock, as one does after the Mac slept (N7).
    Object.defineProperty(window.performance, "timeOrigin", { value: 1, configurable: true })
    window.performance.now = () => 1
    await archiveFirst()
    const mine = sent.filter((entry) => entry.message.type === "dezzi-desk:toast" && entry.message.action === true).at(-1).message.shownAt
    // Stamped with the wall clock every frame shares (re-review N7).
    assert.ok(Math.abs(mine - Date.now()) < 5000, "Home's stamp is not the wall clock")
    said({ shownAt: mine - 30, action: true })
    assert.equal(text(), "Archived host app.", "an older desk Undo dropped Home's")
    $("toast").querySelector("button").click()
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(text(), "Restored host app.", "a plain toast waited after crossing Undos")
    // 3. An Undo that loses quietly to the desk's newer one still says "gone".
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await archiveFirst()
    const gone = () => sent.filter((entry) => entry.message.type === "dezzi-desk:toast" && entry.message.gone === true).length
    const before = gone()
    said({ shownAt: Date.now() + 1000, action: true })
    assert.equal($("toast").children.length, 0)
    assert.equal(gone(), before + 1, "an Undo that lost quietly did not say gone")
    // 4. A page that unloads with its Undo up says "gone".
    said({ gone: true })
    await archiveFirst()
    const unloading = gone()
    window.dispatchEvent(new window.Event("pagehide"))
    assert.equal(gone(), unloading + 1, "a page that unloaded with its Undo up did not say gone")
  } finally {
    dom.window.close()
  }
})

/*
 * Journey b: the start screen was dark whatever the Mac was set to
 * (`color-scheme: dark` and nothing else), so a light system got the dark
 * screen. It follows the system now, with the chrome's own light column, and
 * its words are measured on their grounds in both themes.
 */
await check("the start screen follows the Mac's light or dark appearance, and its words clear 4.5:1 in both, in every accent", async () => {
  const { themeDeclarations, ACCENT_COLORS, DEFAULT_ACCENT } = await import("../dist/tokens.mjs")
  const { parseColor, ratio, over, themeBlock } = await import("../tools/contrast.mjs")
  assert.match(startScreenPage(), /<meta name="color-scheme" content="light dark">/)
  const css = startScreenStyle()
  assert.match(css, /:root \{\s*color-scheme: light dark;/)
  const at = css.indexOf("@media (prefers-color-scheme: light)")
  assert.notEqual(at, -1, "the start screen has no light theme")
  const block = css.slice(at, css.indexOf("}", at))
  assert.match(block, /color-scheme: light;/)
  for (const line of themeDeclarations("light", "").split("\n")) assert.ok(block.includes(line), `the light theme lacks ${line}`)
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const aliases = themeBlock(bare, ":root")
  const lightRoles = new Map(themeDeclarations("light", "").split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(": ") + 2, -1)]))
  /*
   * Every accent, in both appearances, from the page's own accent rules: the
   * dark rule first, the light one inside the light media query after it.
   * Indigo is the palette itself and has no rule.
   */
  const lightAccents = bare.slice(bare.lastIndexOf("@media (prefers-color-scheme: light)"))
  const themes = []
  for (const { id } of ACCENT_COLORS) {
    const selector = `:root[data-de-accent="${id}"]`
    const own = (from) => (id === DEFAULT_ACCENT ? new Map() : themeBlock(from, selector))
    themes.push([`${id} dark`, new Map([...aliases, ...own(bare)])])
    themes.push([`${id} light`, new Map([...aliases, ...lightRoles, ...own(lightAccents)])])
  }
  for (const [name, theme] of themes) {
    const c = (value) => {
      const parsed = parseColor(value, theme)
      assert.ok(parsed, `${name}: cannot resolve ${value}`)
      return parsed
    }
    const page = c("var(--bg-sunken)")
    const fill = (value) => over(c(value), page)
    const pairs = [
      ["var(--text)", "var(--bg-sunken)"], ["var(--text)", "var(--bg)"], ["var(--text-muted)", "var(--bg)"],
      ["var(--text-dim)", "var(--bg)"], ["var(--text-dim)", "var(--field)"], ["var(--text-muted)", "var(--row-selected)"],
      ["var(--text)", "var(--bg-raised)"], ["var(--accent-text)", "var(--bg-raised)"], ["var(--accent-text)", "var(--bg-raised-hover)"],
      ["var(--on-accent)", "var(--accent-surface)"], ["var(--on-accent)", "var(--accent-surface-hover)"],
    ]
    for (const [ink, ground] of pairs) {
      const under = fill(ground)
      const measured = ratio(over(c(ink), under), under)
      assert.ok(measured >= 4.5, `${name}: ${ink} on ${ground} is ${measured}:1`)
    }
    // The focus ring and the chosen row's edge are marks, owed 3:1 on the card.
    for (const ground of ["var(--bg)", "var(--row-selected)"]) {
      const under = fill(ground)
      const measured = ratio(over(c("var(--accent)"), under), under)
      assert.ok(measured >= 3, `${name}: var(--accent) on ${ground} is ${measured}:1`)
    }
  }
})

// ── Agents (GET and POST /api/agents, CONTRACT.md of the local-agents build) ──

console.log("\nAgents: the page")

/** Every state of the contract's table, in catalog order; two missing, for the line's order. */
const AGENT_ROWS = [
  { id: "cloudcode", name: "CloudCode", state: "connected", command: "cloudcode", version: "1.4.2", needs: null },
  { id: "jetski", name: "JetSki", state: "off", command: "jetski", version: null, needs: null },
  { id: "agy", name: "Antigravity", state: "missing", command: "agy", version: null, needs: null },
  { id: "gemini", name: "Gemini CLI", state: "missing", command: "gemini", version: null, needs: null },
  {
    id: "claude", name: "Claude Code", state: "adapter", command: "claude-agent-acp", version: null,
    needs: { cli: "claude", package: "@agentclientprotocol/claude-agent-acp" },
  },
]

/*
 * The two routes, canned. A GET answers the rows; a POST goes to `answer`,
 * which by default connects or disconnects as the server would. Every POST
 * body lands in `posts`.
 */
function agentRoutes(rows = AGENT_ROWS, answer = null) {
  const server = { rows: rows.map((row) => ({ ...row })), posts: [], answer }
  server.route = async (_url, sent) => {
    if (!sent) return { agents: server.rows.map((row) => ({ ...row })) }
    server.posts.push(sent)
    if (server.answer) return server.answer(sent)
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = sent.connected ? "connected" : "off"
    return { ok: true, agent: { ...row } }
  }
  return server
}
const mountAgents = (server, before = () => {}) =>
  mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, { "/api/agents": server ? server.route : () => null }, before)
const openAgents = (window) => window.sessionStorage.setItem("dezzi.start.agents-open", "1")
const agentParts = (dom) => {
  const $ = (id) => dom.window.document.getElementById(id)
  const row = (id) => $("agents").querySelector(`[data-id="${id}"]`)
  return {
    $,
    row,
    word: (id) => row(id).querySelector(".agent-state").textContent,
    button: (id) => row(id).querySelector("button"),
  }
}
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))
/** A promise and its resolve, for an answer the case lets out when it chooses. */
function deferred() {
  let resolve
  const promise = new Promise((done) => (resolve = done))
  return { promise, resolve }
}

await check("Agents is not on the screen with no agents, on a 404 from an older server, or with no answer", async () => {
  for (const route of [() => ({ agents: [] }), () => null, () => { throw new Error("offline") }]) {
    const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, { "/api/agents": route })
    try {
      const { $ } = agentParts(dom)
      assert.ok(dom.requests.some((request) => request.path === "/api/agents"), "the page never asked for the agents")
      assert.equal($("agents-section").hidden, true)
      // And says nothing about it: no error line anywhere on the screen.
      assert.equal($("agents-error").hidden, true)
      assert.ok([...dom.window.document.querySelectorAll('[role="alert"]')].every((node) => node.hidden), "a missing agents route raised an error")
    } finally {
      dom.window.close()
    }
  }
})

await check("Agents arrives closed after the form, its count the connected agents, and opens for the session", async () => {
  const dom = await mountAgents(agentRoutes())
  try {
    const { $ } = agentParts(dom)
    assert.equal($("agents-section").hidden, false)
    assert.equal($("agents-section").closest("form"), null, "the agents are inside the form's lists")
    assert.equal($("form").nextElementSibling, $("agents-section"), "Agents does not stand right after the form")
    assert.equal($("agents-toggle").className, "disclosure", "not the Archived apps control")
    assert.equal($("agents-toggle").getAttribute("aria-expanded"), "false")
    assert.equal($("agents-body").hidden, true)
    // One agent of five is connected: the count says so, in words.
    assert.equal($("agents-count").textContent, "1 connected")
    const asked = dom.requests.filter((request) => request.path === "/api/agents").length
    $("agents-toggle").click()
    assert.equal($("agents-body").hidden, false)
    assert.equal($("agents-toggle").getAttribute("aria-expanded"), "true")
    assert.equal(dom.window.sessionStorage.getItem("dezzi.start.agents-open"), "1")
    await settle()
    assert.equal(dom.requests.filter((request) => request.path === "/api/agents").length, asked + 1, "opening did not read the list again")
    $("agents-toggle").click()
    assert.equal($("agents-body").hidden, true)
    assert.equal(dom.window.sessionStorage.getItem("dezzi.start.agents-open"), "0")
  } finally {
    dom.window.close()
  }
  const again = await mountAgents(agentRoutes(), openAgents)
  try {
    assert.equal(again.window.document.getElementById("agents-body").hidden, false, "opened in this session, it arrived closed")
  } finally {
    again.window.close()
  }
})

await check("rows are only for agents with an action: Connected with Disconnect, Connect alone when off", async () => {
  const dom = await mountAgents(agentRoutes(), openAgents)
  try {
    const { $, row, word, button } = agentParts(dom)
    // Two of the five agents can be acted on; the other three have no row.
    assert.deepEqual([...$("agents").children].map((item) => item.dataset.id), ["cloudcode", "jetski"], "not the actionable agents in the server's order")
    assert.deepEqual([...$("agents").children].map((item) => item.querySelector(".agent-name").textContent), ["CloudCode", "JetSki"])
    assert.equal(word("cloudcode"), "Connected")
    assert.equal(row("cloudcode").querySelector(".agent-state").dataset.state, "connected")
    assert.equal(button("cloudcode").textContent, "Disconnect")
    assert.equal(button("cloudcode").dataset.action, "disconnect")
    assert.equal(word("jetski"), "")
    assert.equal(button("jetski").textContent, "Connect")
    assert.equal(button("jetski").dataset.action, "connect")
    for (const item of $("agents").children) {
      // Name, state slot, and the one button every row has.
      assert.deepEqual([...item.children].map((part) => part.className), ["agent-name", "agent-state", "row-action"])
      assert.equal(item.querySelector("svg, img, .badge, .chip"), null, "a state drew more than a word")
    }
    assert.equal($("agents").hidden, false)
    // The version, quietly, on the word; none without one.
    assert.equal(row("cloudcode").querySelector(".agent-state").title, "CloudCode 1.4.2")
    assert.equal(row("jetski").querySelector(".agent-state").hasAttribute("title"), false)
  } finally {
    dom.window.close()
  }
})

await check("Connect says Checking…, takes one press, then patches the row and keeps focus on its button", async () => {
  const gate = deferred()
  const server = agentRoutes(AGENT_ROWS, async (sent) => {
    await gate.promise
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = "connected"
    row.version = "0.9.0"
    return { ok: true, agent: { ...row } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, row, word, button } = agentParts(dom)
    const connect = button("jetski")
    connect.focus()
    connect.click()
    await settle()
    assert.equal(word("jetski"), "Checking…")
    assert.equal(row("jetski").getAttribute("aria-busy"), "true")
    assert.equal(connect.getAttribute("aria-disabled"), "true")
    assert.equal(connect.disabled, false, "a checking button left the Tab order")
    assert.equal(connect.textContent, "Connect")
    assert.equal(dom.window.document.activeElement, connect)
    connect.click()
    connect.click()
    await settle()
    assert.equal(server.posts.length, 1, "a second press sent a second connect")
    assert.deepEqual(server.posts[0], { id: "jetski", connected: true })
    gate.resolve()
    await settle()
    assert.equal(word("jetski"), "Connected")
    assert.equal(row("jetski").hasAttribute("aria-busy"), false)
    assert.equal(button("jetski"), connect, "the button was replaced, not patched")
    assert.equal(connect.textContent, "Disconnect")
    assert.equal(connect.getAttribute("aria-label"), "Disconnect JetSki")
    assert.equal(connect.hasAttribute("aria-disabled"), false)
    assert.equal(dom.window.document.activeElement, connect, "focus left the button")
    assert.equal(row("jetski").querySelector(".agent-state").title, "JetSki 0.9.0")
    assert.equal($("agents-count").textContent, "2 connected")
    assert.equal($("agents-error").hidden, true)
  } finally {
    dom.window.close()
  }
})

await check("a failed Connect shows the server's sentence in the section's one error line and puts the row back", async () => {
  let failWith = "JetSki did not answer in 15 seconds."
  const server = agentRoutes(AGENT_ROWS, (sent) => {
    if (sent.id === "cloudcode") return { ok: true, agent: { ...server.rows[0], state: "off" } }
    if (failWith === null) throw new Error("offline")
    return { [STATUS]: 502, body: { error: failWith, agent: { ...server.rows[1] } } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, word, button } = agentParts(dom)
    button("jetski").focus()
    button("jetski").click()
    await settle()
    assert.equal($("agents-error").getAttribute("role"), "alert")
    assert.equal($("agents-error").className, "error")
    assert.equal($("agents-error").textContent, "JetSki did not answer in 15 seconds.")
    assert.equal($("agents-error").hidden, false)
    assert.equal(word("jetski"), "")
    assert.equal(button("jetski").textContent, "Connect")
    assert.equal(button("jetski").hasAttribute("aria-disabled"), false)
    assert.equal(dom.window.document.activeElement, button("jetski"))
    assert.equal(dom.window.document.querySelectorAll("#agents-section .error").length, 1, "more than one error line")
    // The next failure replaces the line rather than adding one.
    failWith = "JetSki is not an ACP agent."
    button("jetski").click()
    await settle()
    assert.equal($("agents-error").textContent, "JetSki is not an ACP agent.")
    // A network failure says what the page says everywhere else for it.
    failWith = null
    button("jetski").click()
    await settle()
    assert.equal($("agents-error").textContent, "Lost contact with the editor. Check the terminal it is running in, then reload this page.")
    assert.equal(word("jetski"), "")
    // A press on another row clears it.
    button("cloudcode").click()
    assert.equal($("agents-error").hidden, true)
    assert.equal($("agents-error").textContent, "")
    // A success leaves it clear.
    await settle()
    assert.equal($("agents-error").hidden, true)
    assert.equal(word("cloudcode"), "")
  } finally {
    dom.window.close()
  }
})

await check("Disconnect patches the row in place, with no confirmation", async () => {
  const server = agentRoutes()
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, word, button } = agentParts(dom)
    const disconnect = button("cloudcode")
    disconnect.focus()
    disconnect.click()
    await settle()
    assert.deepEqual(server.posts, [{ id: "cloudcode", connected: false }])
    assert.equal(word("cloudcode"), "")
    assert.equal(button("cloudcode"), disconnect)
    assert.equal(disconnect.textContent, "Connect")
    assert.equal(disconnect.getAttribute("aria-label"), "Connect CloudCode")
    assert.equal(dom.window.document.activeElement, disconnect)
    assert.equal($("agents-count").textContent, "0 connected")
    assert.equal(dom.window.document.querySelector('[role="dialog"]:not([hidden])'), null)
    assert.equal($("toast").textContent, "", "a disconnect toasted")
  } finally {
    dom.window.close()
  }
})

await check("under the list: only actionable adapter install notes, no help paragraph or uninstalled list", async () => {
  const dom = await mountAgents(agentRoutes(), openAgents)
  try {
    const { $ } = agentParts(dom)
    const notes = [...$("agents-notes").children]
    assert.equal($("agents-notes").hidden, false)
    assert.deepEqual(notes.map((note) => note.textContent), [
      "Claude Code needs its adapter: npm install -g @agentclientprotocol/claude-agent-acp",
    ])
    assert.equal(notes[0].querySelector("code").textContent, "npm install -g @agentclientprotocol/claude-agent-acp")
    assert.ok(notes.every((note) => note.classList.contains("note")))
    // Order in the body: list, error line, notes (no redundant help paragraph).
    assert.deepEqual([...$("agents-body").children].map((node) => node.id), ["agents", "agents-error", "agents-notes"])
    assert.equal($("agents-help"), null, "redundant help subtext stayed under Agents")
  } finally {
    dom.window.close()
  }
  // Every agent installed and usable, or missing ones alongside installed ones: no notes at all.
  for (const slice of [AGENT_ROWS.slice(0, 2), AGENT_ROWS.slice(0, 4)]) {
    const clean = await mountAgents(agentRoutes(slice), openAgents)
    try {
      assert.equal(clean.window.document.getElementById("agents-notes").hidden, true)
      assert.equal(clean.window.document.getElementById("agents-notes").children.length, 0)
    } finally {
      clean.window.close()
    }
  }
})

await check("with nothing to act on, the list draws nothing and shows adapter notes or one short empty line", async () => {
  const dom = await mountAgents(agentRoutes(AGENT_ROWS.slice(2)), openAgents)
  try {
    const { $ } = agentParts(dom)
    assert.equal($("agents-section").hidden, false, "a server that listed agents drew no section")
    assert.equal($("agents").children.length, 0)
    assert.equal($("agents").hidden, true, "an empty list still draws its box")
    assert.equal($("agents-count").textContent, "0 connected")
    assert.deepEqual([...$("agents-notes").children].map((note) => note.textContent), [
      "Claude Code needs its adapter: npm install -g @agentclientprotocol/claude-agent-acp",
    ])
    // The style hides a [hidden] list outright, so it leaves no gap in the column.
    assert.match(startScreenStyle(), /\[hidden\] \{ display: none !important; \}/)
  } finally {
    dom.window.close()
  }
  // Zero installed and zero adapter notes: one quiet 4-word line.
  const empty = await mountAgents(agentRoutes(AGENT_ROWS.slice(2, 4)), openAgents)
  try {
    const { $ } = agentParts(empty)
    assert.equal($("agents").hidden, true)
    assert.deepEqual([...$("agents-notes").children].map((note) => note.textContent), ["No local agents installed."])
  } finally {
    empty.window.close()
  }
})

await check("a row whose answer says the agent is gone leaves the list and focus goes to the Agents control", async () => {
  const server = agentRoutes(AGENT_ROWS, (sent) => {
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = "missing"
    return { [STATUS]: 409, body: { error: `${row.name} is not installed on this Mac.`, agent: { ...row } } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, row, button } = agentParts(dom)
    button("jetski").focus()
    button("jetski").click()
    await settle()
    assert.equal(row("jetski"), null, "a row with no action stayed")
    assert.deepEqual([...$("agents").children].map((item) => item.dataset.id), ["cloudcode"])
    assert.equal(dom.window.document.activeElement, $("agents-toggle"), "focus fell to the page")
    assert.equal($("agents-error").textContent, "JetSki is not installed on this Mac.")
  } finally {
    dom.window.close()
  }
})

await check("a refresh that finds a missing agent connected adds its row without moving focus", async () => {
  const server = agentRoutes()
  const dom = await mountAgents(server, openAgents)
  try {
    const { window } = dom
    const { $, word, button } = agentParts(dom)
    button("cloudcode").focus()
    server.rows[2].state = "connected"
    // Past the lists' one-ask-per-1.5 s gap, then back to the front.
    await new Promise((resolve) => setTimeout(resolve, 1600))
    window.dispatchEvent(new window.Event("focus"))
    await settle(60)
    assert.deepEqual([...$("agents").children].map((item) => item.dataset.id), ["cloudcode", "jetski", "agy"])
    assert.equal(word("agy"), "Connected")
    assert.equal(button("agy").textContent, "Disconnect")
    assert.equal($("agents-count").textContent, "2 connected")
    assert.equal(window.document.activeElement, button("cloudcode"), "a refresh moved focus")
    assert.equal($("agents-body").hidden, false)
  } finally {
    dom.window.close()
  }
})

await check("assistive technology hears the disclosure, each button with its agent, and nothing else in a row is a Tab stop", async () => {
  const dom = await mountAgents(agentRoutes(), openAgents)
  try {
    const { $, button } = agentParts(dom)
    const toggle = $("agents-toggle")
    assert.equal(toggle.tagName, "BUTTON")
    assert.equal(toggle.getAttribute("aria-controls"), "agents-body")
    assert.ok($("agents-body").contains($("agents")))
    assert.equal($("agents").getAttribute("aria-label"), "Agents")
    assert.equal(button("cloudcode").getAttribute("aria-label"), "Disconnect CloudCode")
    assert.equal(button("jetski").getAttribute("aria-label"), "Connect JetSki")
    // Tab order through the section: the disclosure, then each row button in order.
    const stops = [...$("agents-section").querySelectorAll("button, a[href], input, select, textarea, [tabindex]")]
      .filter((node) => node.getAttribute("tabindex") !== "-1" && !node.disabled)
    assert.deepEqual(stops, [toggle, button("cloudcode"), button("jetski")])
    // The state word is text in the row, not a name tucked into an attribute.
    assert.equal($("agents").children[0].querySelector(".agent-state").getAttribute("aria-hidden"), null)
  } finally {
    dom.window.close()
  }
})

await check("a refresh on focus patches rows in place, keeps focus and the open section, and leaves a checking row alone", async () => {
  const gate = deferred()
  const server = agentRoutes(AGENT_ROWS, async (sent) => {
    await gate.promise
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = "connected"
    return { ok: true, agent: { ...row } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { window } = dom
    const { $, word, button } = agentParts(dom)
    const connect = button("jetski")
    const cloudItem = $("agents").children[0]
    connect.focus()
    connect.click()
    await settle()
    assert.equal(word("jetski"), "Checking…")
    // Meanwhile CloudCode was disconnected elsewhere, and the server already
    // reports JetSki connected; the window comes back to the front.
    server.rows[0].state = "off"
    server.rows[1].state = "connected"
    const asked = () => dom.requests.filter((request) => request.path === "/api/agents").length
    const before = asked()
    await new Promise((resolve) => setTimeout(resolve, 1600))
    window.dispatchEvent(new window.Event("focus"))
    await settle(60)
    assert.equal(asked(), before + 1, "a focus did not read the agents again")
    assert.equal($("agents").children[0], cloudItem, "a refresh rebuilt the rows")
    assert.equal(word("cloudcode"), "")
    assert.equal(button("cloudcode").textContent, "Connect")
    assert.equal(word("jetski"), "Checking…", "a refresh interrupted a row that is checking")
    assert.equal(connect.getAttribute("aria-disabled"), "true")
    assert.equal(window.document.activeElement, connect, "a refresh moved focus")
    assert.equal($("agents-body").hidden, false, "a refresh closed the section")
    gate.resolve()
    await settle()
    assert.equal(word("jetski"), "Connected")
    assert.equal(window.document.activeElement, connect)
  } finally {
    dom.window.close()
  }
})

/** Past the lists' one-ask-per-1.5 s gap, then back to the front: one more read of the agents. */
async function refocus(window) {
  await new Promise((resolve) => setTimeout(resolve, 1600))
  window.dispatchEvent(new window.Event("focus"))
  await settle(60)
}

await check("the count says what it counts, in sight: Agents 1 connected, and 0 connected when none", async () => {
  const dom = await mountAgents(agentRoutes())
  try {
    const { $ } = agentParts(dom)
    assert.equal($("agents-toggle").textContent.trim(), "Agents 1 connected", "no space, or the words are not in the control")
    assert.equal($("agents-toggle").querySelector(".sr-only"), null, "a hidden word stayed in the control")
    assert.equal($("agents-count").className, "disclosure-count")
  } finally {
    dom.window.close()
  }
  const none = await mountAgents(agentRoutes(AGENT_ROWS.slice(1)))
  try {
    assert.equal(none.window.document.getElementById("agents-toggle").textContent.trim(), "Agents 0 connected")
  } finally {
    none.window.close()
  }
})

await check("a screen reader hears the check: each button is described by its state word, and one status node says start and success", async () => {
  const gate = deferred()
  const server = agentRoutes(AGENT_ROWS, async (sent) => {
    const row = server.rows.find((entry) => entry.id === sent.id)
    if (sent.connected) await gate.promise
    row.state = sent.connected ? "connected" : "off"
    return { ok: true, agent: { ...row } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, row, button } = agentParts(dom)
    const status = $("agents-status")
    assert.equal(status.getAttribute("role"), "status")
    assert.ok(status.classList.contains("sr-only"))
    assert.ok($("agents-section").contains(status))
    assert.equal(status.textContent, "", "the status node did not start empty")
    for (const id of ["cloudcode", "jetski"]) {
      assert.equal(row(id).querySelector(".agent-state").id, `agent-state-${id}`)
      assert.equal(button(id).getAttribute("aria-describedby"), `agent-state-${id}`)
    }
    button("jetski").click()
    await settle()
    assert.equal(status.textContent, "Checking JetSki…")
    assert.equal(dom.window.document.getElementById(button("jetski").getAttribute("aria-describedby")).textContent, "Checking…")
    assert.equal(row("jetski").getAttribute("aria-busy"), "true")
    gate.resolve()
    await settle()
    assert.equal(status.textContent, "JetSki connected.")
    assert.equal(status.childNodes.length, 1, "the status node was added to, not replaced")
    button("cloudcode").click()
    await settle()
    assert.equal(status.textContent, "CloudCode disconnected.")
  } finally {
    dom.window.close()
  }
  // A failure is said by the alert, so the status node is quiet.
  const failing = await mountAgents(agentRoutes(AGENT_ROWS, (sent) => ({ [STATUS]: 502, body: { error: "JetSki did not answer in 15 seconds.", agent: { ...AGENT_ROWS[1] } } })), openAgents)
  try {
    const { $, button } = agentParts(failing)
    button("jetski").click()
    await settle()
    assert.equal($("agents-status").textContent, "")
    assert.equal($("agents-error").textContent, "JetSki did not answer in 15 seconds.")
  } finally {
    failing.window.close()
  }
})

await check("the error line goes when the section closes, even after the last row left on a 409", async () => {
  const server = agentRoutes([AGENT_ROWS[1], AGENT_ROWS[2]], (sent) => {
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = "missing"
    return { [STATUS]: 409, body: { error: `${row.name} is not installed on this Mac.`, agent: { ...row } } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { window } = dom
    const { $, button } = agentParts(dom)
    button("jetski").click()
    await settle()
    assert.equal($("agents").children.length, 0, "the last row stayed")
    assert.equal($("agents-error").textContent, "JetSki is not installed on this Mac.")
    // A read that changes nothing about JetSki leaves the line.
    await refocus(window)
    assert.equal($("agents-error").hidden, false, "a read with JetSki still missing cleared the line")
    $("agents-toggle").click()
    assert.equal($("agents-error").hidden, true, "closing the section left the line")
    assert.equal($("agents-error").textContent, "")
    $("agents-toggle").click()
    await settle()
    assert.equal($("agents-error").hidden, true, "the line came back on opening")
  } finally {
    dom.window.close()
  }
})

await check("the error line goes when a read shows its agent in another state, or not listed, and stays while nothing changed", async () => {
  const server = agentRoutes(AGENT_ROWS, (sent) => {
    const row = server.rows.find((entry) => entry.id === sent.id)
    return { [STATUS]: 502, body: { error: `${row.name} did not answer in 15 seconds.`, agent: { ...row } } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { window } = dom
    const { $, word, button } = agentParts(dom)
    button("jetski").focus()
    button("jetski").click()
    await settle()
    assert.equal($("agents-error").textContent, "JetSki did not answer in 15 seconds.")
    // Another agent changed; JetSki did not: the line stays.
    server.rows[0].state = "off"
    await refocus(window)
    assert.equal($("agents-error").hidden, false, "a read that changed nothing about JetSki cleared the line")
    // JetSki fixed in a terminal: the refresh shows it Connected, and the red line goes.
    server.rows[1].state = "connected"
    await refocus(window)
    assert.equal(word("jetski"), "Connected")
    assert.equal($("agents-error").hidden, true, "Connected drew under a line that says it failed")
    assert.equal(window.document.activeElement, button("jetski"))
    // An agent that is no longer listed takes its line with it.
    server.rows[1].state = "off"
    await refocus(window)
    button("jetski").click()
    await settle()
    assert.equal($("agents-error").hidden, false)
    server.rows.splice(1, 1)
    await refocus(window)
    assert.equal($("agents-error").hidden, true, "the line outlived its agent")
  } finally {
    dom.window.close()
  }
})

await check("the lost-contact line goes when a read of the list answers again", async () => {
  let down = false
  const server = agentRoutes()
  const route = server.route
  server.route = async (url, sent) => {
    if (down) throw new TypeError("Failed to fetch")
    return route(url, sent)
  }
  const dom = await mountAgents(server, openAgents)
  try {
    const { window } = dom
    const { $, word, button } = agentParts(dom)
    down = true
    button("jetski").click()
    await settle()
    assert.equal($("agents-error").textContent, "Lost contact with the editor. Check the terminal it is running in, then reload this page.")
    // Still down: a read with no answer leaves the line and the rows.
    await refocus(window)
    assert.equal($("agents-error").hidden, false)
    down = false
    await refocus(window)
    assert.equal($("agents-error").hidden, true, "contact came back and the line stayed")
    assert.equal(word("jetski"), "")
  } finally {
    dom.window.close()
  }
})

await check("a GET that lands after a press's answer, or after a newer GET, is dropped", async () => {
  const gates = []
  const server = agentRoutes()
  const route = server.route
  server.route = async (url, sent) => {
    if (sent || !gates.length) return route(url, sent)
    // The snapshot is the server's state when asked, answered when let out.
    const answer = await route(url, sent)
    await gates.shift().promise
    return answer
  }
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, word, button } = agentParts(dom)
    // A slow read asked with JetSki off; then Connect answers Connected.
    const slow = deferred()
    gates.push(slow)
    $("agents-toggle").click()
    $("agents-toggle").click()
    await settle()
    button("jetski").click()
    await settle()
    assert.equal(word("jetski"), "Connected")
    slow.resolve()
    await settle()
    assert.equal(word("jetski"), "Connected", "a read asked before the press undid its answer")
    // A slow read asked with CloudCode connected, then a newer one after it disconnected elsewhere.
    const older = deferred()
    gates.push(older)
    $("agents-toggle").click()
    $("agents-toggle").click()
    await settle()
    server.rows[0].state = "off"
    $("agents-toggle").click()
    $("agents-toggle").click()
    await settle()
    assert.equal(word("cloudcode"), "")
    older.resolve()
    await settle()
    assert.equal(word("cloudcode"), "", "an older read landed over a newer one")
  } finally {
    dom.window.close()
  }
})

await check("a failed read after a good one keeps the rows, the section and its count, and says nothing", async () => {
  let failing = false
  const server = agentRoutes()
  const route = server.route
  server.route = async (url, sent) => (failing ? null : route(url, sent))
  const dom = await mountAgents(server, openAgents)
  try {
    const { window } = dom
    const { $ } = agentParts(dom)
    failing = true
    await refocus(window)
    assert.ok(dom.requests.filter((request) => request.path === "/api/agents").length >= 2)
    assert.equal($("agents-section").hidden, false)
    assert.deepEqual([...$("agents").children].map((item) => item.dataset.id), ["cloudcode", "jetski"])
    assert.equal($("agents-count").textContent, "1 connected")
    assert.equal($("agents-error").hidden, true)
  } finally {
    dom.window.close()
  }
})

await check("Agents is hidden on the Continue editing card and back with Open another app", async () => {
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/agents": agentRoutes().route,
    "/api/status": () => statusOf([SHOP]),
  })
  try {
    const { $ } = agentParts(dom)
    assert.equal($("current").hidden, false, "the card is not up")
    assert.equal($("agents-section").hidden, true, "the agents stood beside the card")
    $("current-change").click()
    await settle()
    assert.equal($("form").hidden, false)
    assert.equal($("agents-section").hidden, false, "Open another app did not bring the agents back")
  } finally {
    dom.window.close()
  }
})

await check("a Disconnect still out keeps Connected, never Checking…, and takes no second press", async () => {
  const gate = deferred()
  const server = agentRoutes(AGENT_ROWS, async (sent) => {
    await gate.promise
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = "off"
    return { ok: true, agent: { ...row } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, row, word, button } = agentParts(dom)
    const disconnect = button("cloudcode")
    disconnect.click()
    await settle()
    assert.equal(word("cloudcode"), "Connected")
    assert.equal(row("cloudcode").hasAttribute("aria-busy"), false)
    assert.equal(disconnect.getAttribute("aria-disabled"), "true")
    assert.equal($("agents-status").textContent, "")
    disconnect.click()
    gate.resolve()
    await settle()
    assert.equal(server.posts.length, 1, "a second press sent a second disconnect")
    assert.equal(word("cloudcode"), "")
  } finally {
    dom.window.close()
  }
})

await check("a 409 that says the agent needs its adapter takes the row away and shows its install note", async () => {
  const server = agentRoutes(AGENT_ROWS, (sent) => {
    const row = server.rows.find((entry) => entry.id === sent.id)
    row.state = "adapter"
    row.needs = { cli: "jetski", package: "@example/jetski-acp" }
    return { [STATUS]: 409, body: { error: `${row.name} needs its adapter. Install it with: npm install -g @example/jetski-acp`, agent: { ...row } } }
  })
  const dom = await mountAgents(server, openAgents)
  try {
    const { $, row, button } = agentParts(dom)
    button("jetski").focus()
    button("jetski").click()
    await settle()
    assert.equal(row("jetski"), null)
    assert.equal(dom.window.document.activeElement, $("agents-toggle"))
    assert.deepEqual([...$("agents-notes").children].map((note) => note.textContent), [
      "JetSki needs its adapter: npm install -g @example/jetski-acp",
      "Claude Code needs its adapter: npm install -g @agentclientprotocol/claude-agent-acp",
    ])
    assert.equal($("agents-error").textContent, "JetSki needs its adapter. Install it with: npm install -g @example/jetski-acp")
  } finally {
    dom.window.close()
  }
})

await check("Agents shows only on the chooser, never over the wait, and is back with the chooser", async () => {
  const server = agentRoutes()
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/agents": server.route,
    "/api/start": () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }),
    "/api/status": () => ({ ready: false, editing: null, stopped: null, editors: [] }),
  })
  try {
    const { $ } = agentParts(dom)
    const face = () => dom.window.document.querySelector("main").dataset.face
    // The first paint is the chooser before any face is set.
    assert.equal($("form").hidden, false)
    assert.equal($("agents-section").hidden, false)
    await pressStart(dom, 100)
    assert.equal(face(), "waiting")
    assert.equal($("agents-section").hidden, true, "the agents stayed up over the wait")
    $("waiting-back").click()
    await settle()
    assert.equal(face(), "chooser")
    assert.equal($("agents-section").hidden, false)
    // The served script parses as the browser receives it (no backslash lost).
    assert.doesNotThrow(() => new Function(CLIENT))
    assert.ok(CLIENT.includes("Checking…"))
  } finally {
    dom.window.close()
  }
})

// ── Accent rendering and the waiting avatar (Appearance picker moved to Changes › Settings) ──

console.log("\nAppearance")

const { ACCENT_COLORS, DEFAULT_ACCENT, avatarToneDeclarations: toneDeclarations } = await import("../dist/tokens.mjs")
const { writeAccent, writeDeskTheme } = await import("../runtime/appearance.mjs")
const { mergeEntries: mergeAppearance } = await import("../runtime/app-storage.mjs")
const htmlTag = (html) => /<html[^>]*>/.exec(html)[0]

await check("the page renders in the stored accent with no Appearance picker on the start screen", async () => {
  const teal = htmlTag(startScreenPage({ accent: "teal" }))
  assert.match(teal, / data-de-accent="teal"/)
  assert.ok(teal.includes(`style="${toneDeclarations("#12a5b8")}"`), teal)
  for (const accent of [undefined, "indigo", "plaid", "<x>"]) {
    const tag = htmlTag(startScreenPage({ accent }))
    assert.doesNotMatch(tag, /data-de-accent/, `${accent} drew an attribute`)
    assert.ok(tag.includes(`style="${toneDeclarations("#4a5df9")}"`), `${accent}: ${tag}`)
  }
  assert.match(htmlTag(startScreenPage({ theme: "dark" })), / data-de-theme="dark"/)
  assert.match(htmlTag(startScreenPage({ theme: "light" })), / data-de-theme="light"/)
  assert.doesNotMatch(htmlTag(startScreenPage({ theme: "bogus" })), /data-de-theme/)
  // Appearance settings moved out of the start screen into the Changes tab's Settings section.
  const dom = new JSDOM(startScreenPage({ accent: "yellow" }))
  const $ = (id) => dom.window.document.getElementById(id)
  assert.equal($("appearance-section"), null, "Appearance section stayed on the start screen")
  assert.equal($("appearance-toggle"), null, "Appearance toggle stayed on the start screen")
  assert.equal($("swatches"), null, "Accent swatches stayed on the start screen")
  assert.equal($("accent-avatar"), null, "Appearance avatar stayed on the start screen")
  // The stylesheet still re-declares the roles for each of the seven others, in dark, explicit light, and OS light.
  const css = startScreenStyle()
  for (const { id } of ACCENT_COLORS) {
    const darkCount = css.split(`:root[data-de-accent="${id}"] {`).length - 1
    const explicitLightCount = css.split(`:root[data-de-theme="light"][data-de-accent="${id}"] {`).length - 1
    const mediaLightCount = css.split(`:root[data-de-accent="${id}"]:not([data-de-theme="dark"]) {`).length - 1
    assert.equal(darkCount, id === DEFAULT_ACCENT ? 0 : 1, `${id} has ${darkCount} dark rules`)
    assert.equal(explicitLightCount, id === DEFAULT_ACCENT ? 0 : 1, `${id} has ${explicitLightCount} explicit light rules`)
    assert.equal(mediaLightCount, id === DEFAULT_ACCENT ? 0 : 1, `${id} has ${mediaLightCount} media light rules`)
  }
  // Palette crossfade shares the editor's 250ms curve and suppresses descendant color lag mid-switch.
  assert.match(css, /@property --de-color-bg \{/)
  assert.match(css, /transition: .*--de-color-bg 250ms cubic-bezier\(0\.32, 0\.72, 0, 1\)/)
  assert.match(css, /:root\[data-de-theme-switching\] \*/)
  // Hardened scrollbar rule: transparent track everywhere, thumb shown only on hover or scroll.
  assert.match(css, /\*::-webkit-scrollbar,[\s\S]*?background:\s*transparent/)
  assert.match(css, /\*::-webkit-scrollbar-track,[\s\S]*?\*::-webkit-scrollbar-track-piece,[\s\S]*?background:\s*transparent/)
  assert.match(css, /\*::-webkit-scrollbar-thumb,[\s\S]*?background-color:\s*transparent/)
  assert.match(css, /\*:not\(html\):hover::-webkit-scrollbar-thumb/)
  assert.match(css, /\[data-scrolling\]::-webkit-scrollbar-thumb/)
})

await check("the start screen serves stored accents and desk theme on GET / and has no POST /api/appearance route", async () => {
  const own = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    assert.equal(writeAccent("green"), true)
    assert.match(htmlTag(await (await fetch(`${own.url}/`)).text()), /data-de-accent="green"/)
    assert.equal(writeDeskTheme("dark"), true)
    assert.match(htmlTag(await (await fetch(`${own.url}/`)).text()), /data-de-theme="dark"/)
    assert.equal(writeDeskTheme("light"), true)
    assert.match(htmlTag(await (await fetch(`${own.url}/`)).text()), /data-de-theme="light"/)
    const gone = await json(`${own.url}/api/appearance`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accent: "red" }),
    })
    assert.equal(gone.status, 404, "POST /api/appearance was not removed")
    assert.equal(writeAccent("indigo"), true)
    assert.doesNotMatch(htmlTag(await (await fetch(`${own.url}/`)).text()), /data-de-accent/)
  } finally {
    mergeAppearance([{ key: "dezzi.appearance", value: null, deleted: true, updatedAt: Date.now() + 1000 }])
    own.close()
  }
})

await check("in the Mac app the start screen still follows dezzi-desk:accent and dezzi-desk:theme live, only from the desk origin", async () => {
  const sent = []
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {}, deskFrame(sent))
  try {
    const { window } = dom
    const say = (data, origin = DESK) => window.dispatchEvent(new window.MessageEvent("message", { data, origin }))
    say({ type: "dezzi-desk:accent", accent: "violet" })
    assert.equal(window.document.documentElement.getAttribute("data-de-accent"), "violet")
    assert.equal(window.document.documentElement.style.getPropertyValue("--de-av-k400"), "#8b5cf6")
    assert.equal(sent.filter((entry) => entry.message.type === "dezzi-desk:accent").length, 0, "the desk's accent was echoed back")
    // Another origin, or an id it does not know, changes nothing.
    say({ type: "dezzi-desk:accent", accent: "red" }, "http://localhost:9999")
    say({ type: "dezzi-desk:accent", accent: "plaid" })
    assert.equal(window.document.documentElement.getAttribute("data-de-accent"), "violet")
    // Default removes data-de-accent.
    say({ type: "dezzi-desk:accent", accent: "indigo" })
    assert.equal(window.document.documentElement.hasAttribute("data-de-accent"), false)
    // Theme follows dezzi-desk:theme live only from the desk origin.
    say({ type: "dezzi-desk:theme", theme: "light" }, "http://localhost:9999")
    assert.equal(window.document.documentElement.hasAttribute("data-de-theme"), false)
    say({ type: "dezzi-desk:theme", theme: "light", explicit: true })
    assert.equal(window.document.documentElement.getAttribute("data-de-theme"), "light")
    say({ type: "dezzi-desk:theme", theme: "dark", explicit: true })
    assert.equal(window.document.documentElement.getAttribute("data-de-theme"), "dark")
    assert.equal(window.document.documentElement.hasAttribute("data-de-theme-switching"), true)
    assert.equal(sent.filter((entry) => entry.message.type === "dezzi-desk:theme").length, 0, "the desk's theme was echoed back")
  } finally {
    dom.window.close()
  }
  // A plain browser tab takes no word from a parent.
  const tab = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {})
  try {
    tab.window.dispatchEvent(new tab.window.MessageEvent("message", { data: { type: "dezzi-desk:accent", accent: "red" }, origin: DESK }))
    assert.equal(tab.window.document.documentElement.hasAttribute("data-de-accent"), false)
  } finally {
    tab.window.close()
  }
})

await check("the waiting face's avatar thinks while it waits and looks worried once contact is lost", async () => {
  let down = false
  const dom = await mountPage(ROWS, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/start": () => ({ ok: true, id: "e9", existing: false, replaced: null, url: null }),
    "/api/status": (url) => {
      if (url.searchParams.get("id") && down) throw new TypeError("Failed to fetch")
      return { ready: false, editing: null, stopped: null, editors: [] }
    },
  })
  try {
    const $ = (id) => dom.window.document.getElementById(id)
    const face = $("waiting-avatar")
    assert.equal(face.getAttribute("data-form"), "point")
    assert.equal(face.getAttribute("width"), "40")
    assert.equal($("progress").querySelector(".pulse"), null, "the pulsing dot is still in the heading")
    // Above the heading, in the same face.
    assert.equal(face.parentElement.nextElementSibling, $("progress"))
    await pressStart(dom, 100)
    assert.equal(face.getAttribute("data-emotion"), "think")
    down = true
    await settle(1800)
    assert.equal(dom.window.document.querySelector("main").dataset.face, "lost")
    assert.equal(face.getAttribute("data-emotion"), "oops")
    down = false
    await settle(600)
    assert.equal(face.getAttribute("data-emotion"), "think")
    $("waiting-back").click()
    await settle()
    assert.equal(face.getAttribute("data-emotion"), "idle", "a loop ran on behind the chooser")
  } finally {
    dom.window.close()
  }
})

/*
 * Both avatars on this page start a line on the card's text edge, so each is
 * drawn in its bounding box. The module's default view centers the pointer's
 * optical middle, for a tile, a button or a disc that centers it (Phil,
 * 2026-12-06); on an edge-aligned line that view indents the animal 4px.
 */
await check("the waiting avatar sits on the text edge in its bounding box, not on the optical middle", async () => {
  const page = startScreenPage()
  const { avatarView } = await import("../dist/avatar.mjs")
  const box = avatarView("point", "box")
  const middle = avatarView("point")
  assert.ok(box.x - middle.x > 50, "the two views are the same, so this case checks nothing")
  const r1 = (v) => Math.round(v * 10) / 10
  const want = `viewBox="${r1(box.x)} ${r1(box.y)} ${r1(box.size)} ${r1(box.size)}"`
  const tag = /<svg id="waiting-avatar"[^>]*>/.exec(page)
  assert.ok(tag, "no waiting-avatar")
  assert.ok(tag[0].includes(want), `waiting-avatar is not drawn in its bounding box: ${/viewBox="[^"]*"/.exec(tag[0])}`)
})

await check("the page carries the avatar's stylesheet and script once", async () => {
  const page = startScreenPage()
  const { avatarCss, avatarClientJs } = await import("../dist/avatar.mjs")
  assert.equal(page.split(avatarCss()).length - 1, 1)
  assert.equal(page.split(avatarClientJs()).length - 1, 1)
  assert.equal((page.match(/<script/g) || []).length, 1)
  assert.doesNotThrow(() => new Function(CLIENT))
})

console.log("\nStreamlined modal, overflow actions, and local AI harness commands")

await check("the modal uses borderless list rows, clean selection without a left bar, and 100% corner smoothing", () => {
  const css = startScreenStyle()
  const appRule = /\n\.app \{([^}]*)\}/.exec(css)
  assert.ok(appRule, "missing .app rule")
  assert.match(appRule[1], /background: transparent;/)
  assert.match(appRule[1], /border: 1px solid transparent;/)
  const checkedRule = /\n\.app\[aria-checked="true"\] \{([^}]*)\}/.exec(css)
  assert.ok(checkedRule, "missing selected row rule")
  assert.doesNotMatch(checkedRule[1], /inset 2px 0 0/, "sloppy left border stayed on selected row")
  assert.match(css, /@supports \(corner-shape: round\)/)
  assert.match(css, /corner-shape: var\(--corner\)/)
  assert.match(css, /html\.de-smooth-fallback/)
  // No Editing status rule or top-right agents pill.
  assert.doesNotMatch(css, /\n\.app-open \{/)
  assert.doesNotMatch(css, /\n\.harness-status \{/)
  // Stopped recent rows are separated from running rows by a CSS hairline inside one list.
  assert.match(css, /\.app-item\[data-kind="running"\] \+ \.app-item\[data-kind="recent"\]/)
})

await check("the server stores and detects per-app harness commands, renames apps, and runs start/archive actions", async () => {
  const dir = reactProject({ scripts: {} })
  // Seed a git HEAD so branch detection is exercised too.
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true })
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/feat/streamlined-modal\n")
  const storedNames = {}
  const choreCalls = []
  const fakeHarness = {
    async runChore({ projectRoot, prompt, onDone }) {
      choreCalls.push({ projectRoot, prompt })
      const runId = `chore_${choreCalls.length}`
      const text = prompt.includes("Archive the git branch")
        ? "Archived branch feat/streamlined-modal safely."
        : JSON.stringify({
            startServer: `node -e "require('http').createServer((q,r)=>r.end('ok')).listen(${3188})"`,
            archiveBranch: "echo archived",
            renameApp: "",
          })
      setTimeout(() => {
        onDone?.({ id: runId, agentId: "cloudcode", agentName: "CloudCode", state: "done", text, lastMessage: text })
      }, 15)
      return { ok: true, runId, agentId: "cloudcode", agentName: "CloudCode" }
    },
    choreView() {
      return null
    },
  }
  const serverPort = await freePort()
  const key = rememberPrototype({ projectRoot: dir, appPort: serverPort, packageName: "fixture-app" }).key
  const screen = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    scan: async () => [],
    deskNames: () => ({ ...storedNames }),
    saveDeskName: (appKey, name) => {
      if (name) storedNames[appKey] = name
      else delete storedNames[appKey]
    },
    choreRunner: fakeHarness,
  })
  try {
    const appsBefore = await (await fetch(`${screen.url}/api/apps`)).json()
    const row = appsBefore.recent.find((entry) => entry.key === key)
    assert.ok(row, "recent row missing")
    assert.equal(row.branch, "feat/streamlined-modal")
    assert.deepEqual(row.commands, { startServer: null, archiveBranch: null, renameApp: null })

    // Save commands directly.
    const saved = await json(`${screen.url}/api/prototypes/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        key,
        commands: {
          startServer: `node -e "require('http').createServer((q,r)=>r.end('ok')).listen(${serverPort})"`,
          archiveBranch: "echo archived-ok",
          renameApp: "",
        },
      }),
    })
    assert.equal(saved.status, 200)
    assert.match(saved.body.commands.startServer, /createServer/)
    assert.equal(saved.body.commands.archiveBranch, "echo archived-ok")
    assert.equal(saved.body.commands.renameApp, null)

    // Rename app via /api/prototypes/action works outside the Mac desk.
    const renamed = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, action: "renameApp", name: "Checkout Flow" }),
    })
    assert.equal(renamed.status, 200)
    assert.equal(renamed.body.name, "Checkout Flow")
    assert.equal(storedNames[`${dir}|${serverPort}`], "Checkout Flow")

    // Start server runs the saved startServer command and becomes ready on its port.
    const started = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, action: "startServer" }),
    })
    assert.equal(started.status, 200)
    assert.equal(started.body.pending, true)
    let job
    await until(async () => {
      job = await (await fetch(`${screen.url}/api/prototypes/action?id=${started.body.jobId}`)).json()
      return job.state !== "running"
    }, "startServer job to settle")
    assert.equal(job.state, "done", job.message)

    // Auto-detect commands via the local AI harness.
    const detected = await json(`${screen.url}/api/prototypes/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, detect: true }),
    })
    assert.equal(detected.status, 200)
    assert.equal(detected.body.pending, true)
    let detJob
    await until(async () => {
      detJob = await (await fetch(`${screen.url}/api/prototypes/action?id=${detected.body.jobId}`)).json()
      return detJob.state !== "running"
    }, "detectCommands job")
    assert.equal(detJob.state, "done", detJob.message)
    assert.equal(detJob.commands.archiveBranch, "echo archived")

    // Archive branch runs the saved archiveBranch command and archives in Dezzi.
    const archived = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, action: "archiveBranch", mode: "harness" }),
    })
    assert.equal(archived.status, 200)
    assert.equal(archived.body.pending, true)
    assert.equal(archived.body.mode, "command")
    let archJob
    await until(async () => {
      archJob = await (await fetch(`${screen.url}/api/prototypes/action?id=${archived.body.jobId}`)).json()
      return archJob.state !== "running"
    }, "archiveBranch job")
    assert.equal(archJob.state, "done", archJob.message)
  } finally {
    screen.close()
  }
})

await check("GET /api/prototypes/action?key=… reports authoritative start capability and active jobs, and startServer joins an active job", async () => {
  const dirScript = fs.mkdtempSync(path.join(os.tmpdir(), "dl-cap-script-"))
  const dirHtml = fs.mkdtempSync(path.join(os.tmpdir(), "dl-cap-html-"))
  const dirNext = fs.mkdtempSync(path.join(os.tmpdir(), "dl-cap-next-"))
  const dirMissing = path.join(os.tmpdir(), `dl-cap-missing-${Date.now()}`)
  const realScript = fs.realpathSync(dirScript)
  const realHtml = fs.realpathSync(dirHtml)
  const realNext = fs.realpathSync(dirNext)
  const portScript = await freePort()
  const portHtml = await freePort()
  const portNext = await freePort()

  fs.writeFileSync(
    path.join(realScript, "package.json"),
    JSON.stringify({
      name: "cap-script",
      dependencies: { react: "19.0.0" },
      scripts: { dev: `node -e "setTimeout(()=>require('http').createServer((q,r)=>r.end('ok')).listen(${portScript},'127.0.0.1'),400)"` },
    })
  )
  fs.writeFileSync(path.join(realHtml, "index.html"), "<!doctype html><h1>static</h1>")
  fs.writeFileSync(
    path.join(realNext, "serve.mjs"),
    `import http from "node:http"\nconst p = process.argv.slice(2)\nif (!p.includes("-H") || !p.includes("-p") || !p.includes("${portNext}")) process.exit(2)\nhttp.createServer((_q, r) => r.end("ok")).listen(${portNext}, "127.0.0.1")\n`
  )
  fs.writeFileSync(
    path.join(realNext, "package.json"),
    JSON.stringify({
      name: "cap-next",
      dependencies: { react: "19.0.0", next: "15.0.0" },
      scripts: { dev: "node serve.mjs" },
    })
  )
  fs.writeFileSync(path.join(realNext, "next.config.mjs"), "export default {}\n")

  const keyScript = `${realScript}|${portScript}`
  const keyHtml = `${realHtml}|${portHtml}`
  const keyNext = `${realNext}|${portNext}`
  const keyMissing = `${dirMissing}|${portHtml}`

  // Screen with NO connected harness: script and saved command can start; plain HTML cannot.
  const screen = await createStartScreen({ port: 0, scan: async () => [], mcp: null, updater: null })
  try {
    const capScript = await (
      await fetch(`${screen.url}/api/prototypes/action?key=${encodeURIComponent(keyScript)}&projectRoot=${encodeURIComponent(realScript)}&port=${portScript}`)
    ).json()
    assert.deepEqual(capScript, { job: null, canStart: true, mode: "script", startHint: "Runs npm run dev" })

    const capHtml = await (
      await fetch(`${screen.url}/api/prototypes/action?key=${encodeURIComponent(keyHtml)}&projectRoot=${encodeURIComponent(realHtml)}&port=${portHtml}`)
    ).json()
    assert.deepEqual(capHtml, { job: null, canStart: false, mode: null })

    const capMissing = await (
      await fetch(`${screen.url}/api/prototypes/action?key=${encodeURIComponent(keyMissing)}&projectRoot=${encodeURIComponent(dirMissing)}&port=${portHtml}`)
    ).json()
    assert.deepEqual(capMissing, { job: null, canStart: false, mode: null })

    // Unknown key without valid projectRoot/port still returns 404.
    const unknown = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: keyMissing, action: "startServer" }),
    })
    assert.equal(unknown.status, 404)

    // Unrecorded valid project starts when projectRoot + port match key, and a second click joins the active job.
    const first = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: keyScript, action: "startServer", projectRoot: realScript, port: portScript }),
    })
    assert.equal(first.status, 200)
    assert.equal(first.body.pending, true)
    assert.equal(first.body.mode, "script")

    const activeLookup = await (await fetch(`${screen.url}/api/prototypes/action?key=${encodeURIComponent(keyScript)}`)).json()
    assert.equal(activeLookup.canStart, true)
    assert.equal(activeLookup.job?.id, first.body.jobId)
    assert.equal(activeLookup.job?.state, "running")

    const second = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: keyScript, action: "startServer" }),
    })
    assert.equal(second.status, 200)
    assert.equal(second.body.existing, true)
    assert.equal(second.body.jobId, first.body.jobId)

    let job
    await until(async () => {
      job = await (await fetch(`${screen.url}/api/prototypes/action?id=${first.body.jobId}`)).json()
      return job.state !== "running"
    }, "script startServer job to finish")
    assert.equal(job.state, "done", job.message)

    // Next.js projects forward `-H 127.0.0.1 -p <port>` via defaultScriptCommand.
    const nextStart = await json(`${screen.url}/api/prototypes/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: keyNext, action: "startServer", projectRoot: realNext, port: portNext }),
    })
    assert.equal(nextStart.status, 200)
    assert.match(nextStart.body.command, new RegExp(`-H 127\\.0\\.0\\.1 -p ${portNext}`))
    let nextJob
    await until(async () => {
      nextJob = await (await fetch(`${screen.url}/api/prototypes/action?id=${nextStart.body.jobId}`)).json()
      return nextJob.state !== "running"
    }, "nextjs startServer job to finish")
    assert.equal(nextJob.state, "done", nextJob.message)
  } finally {
    screen.close()
  }

  // With a connected harness, even plain HTML without a dev script reports canStart: true (mode: "harness").
  const withHarness = await createStartScreen({
    port: 0,
    scan: async () => [],
    mcp: null,
    updater: null,
    choreRunner: { agentName: "CloudCode", runChore: async () => ({ ok: true, runId: "r1", agentName: "CloudCode" }), choreView: () => null },
  })
  try {
    const capHarness = await (
      await fetch(`${withHarness.url}/api/prototypes/action?key=${encodeURIComponent(keyHtml)}&projectRoot=${encodeURIComponent(realHtml)}&port=${portHtml}`)
    ).json()
    assert.deepEqual(capHarness, {
      job: null,
      canStart: true,
      mode: "harness",
      startHint: "Asks CloudCode to find and run the start command",
    })
  } finally {
    withHarness.close()
    for (const d of [realScript, realHtml, realNext]) fs.rmSync(d, { recursive: true, force: true })
  }
})

await check("the modal header omits the agents pill and Harness commands reflect connected vs disconnected local AI harness", async () => {
  const server = agentRoutes([
    { id: "cloudcode", name: "CloudCode", state: "connected", command: "cloudcode", version: "1.4.2", needs: null },
    { id: "jetski", name: "JetSki", state: "off", command: "jetski", version: null, needs: null },
  ])
  const recentProto = { ...recentRow(0), branch: "feat/cards", commands: { startServer: "pnpm dev", archiveBranch: null, renameApp: null } }
  const savedCommands = []
  const actionsSent = []
  const dom = await mountPage(keyed, { [KNOWN]: projectSaid(KNOWN) }, {}, {
    "/api/apps": () => ({ apps: keyed, recent: [recentProto], archived: [] }),
    "/api/agents": server.route,
    "/api/prototypes/commands": (_url, body) => {
      savedCommands.push(body)
      return { ok: true, key: body.key, commands: body.commands }
    },
    "/api/prototypes/action": (_url, body) => {
      actionsSent.push(body)
      if (body.action === "archiveBranch") return { ok: true, key: body.key, name: "proto-0", pending: false, dezziOnly: false }
      return { ok: true, key: body.key, name: body.name || "proto-0" }
    },
  })
  try {
    const { document } = dom.window
    const $ = (id) => document.getElementById(id)
    assert.equal($("harness-status"), null, "top-right agents pill stayed in the modal header")

    // Open Harness commands on the stopped recent prototype in the combined list.
    const recentItem = [...$("apps").children].find((item) => item.dataset.kind === "recent")
    recentItem.querySelector(".app-more").click()
    $("row-menu").querySelector('[data-action="commands"]').click()
    assert.equal($("commands-panel").hidden, false)
    assert.equal($("commands-harness-text").textContent, "CloudCode connected")
    assert.equal($("commands-detect").textContent, "Detect with CloudCode")
    assert.equal($("cmd-start").value, "pnpm dev")
    $("cmd-archive").value = "git worktree remove ."
    $("commands-save").click()
    await settle()
    assert.equal($("commands-panel").hidden, true)
    assert.equal(savedCommands.length, 1)
    assert.equal(savedCommands[0].commands.archiveBranch, "git worktree remove .")

    // Archive branch opens inline confirmation when harness is connected or command is set.
    recentItem.querySelector(".app-more").click()
    $("row-menu").querySelector('[data-action="archive"]').click()
    assert.equal($("archive-confirm").hidden, false)
    assert.match($("archive-confirm-title").textContent, /feat\/cards/)
    $("archive-confirm-run").click()
    await settle()
    assert.equal($("archive-confirm").hidden, true)
    assert.equal(actionsSent.some((a) => a.action === "archiveBranch" && a.mode === "harness"), true)

    // Disconnecting the agent updates the Agents section count.
    $("agents-toggle").click()
    await settle()
    assert.equal($("agents-body").hidden, false)
    $("agents").querySelector('[data-id="cloudcode"] button').click()
    await settle()
    assert.equal($("agents-count").textContent, "0 connected")
  } finally {
    dom.window.close()
  }
})

console.log("\nDesktop app wrapper exclusion, historical recent apps, and port changes")

await check("desktop/Mac app wrapper commands, pages, and configured desk ports are excluded from discovery and /api/apps", async () => {
  assert.equal(isDesktopAppWrapperCommand("/opt/homebrew/bin/node /Users/me/Projects/acc-oct22/desktop/mac/desk-server.mjs"), true)
  assert.equal(isDesktopAppWrapperCommand("/Applications/Dezzi.app/Contents/MacOS/Electron --app"), false)
  assert.equal(isDesktopAppWrapperCommand("/tmp/Electron.app/Contents/MacOS/Electron /tmp/app"), true)
  assert.equal(isDesktopAppWrapperCommand("node /repo/desktop/mac/electron-shell.mjs"), true)
  assert.equal(isDesktopAppWrapperCommand("node /repo/node_modules/.bin/vite --port 3051"), false)
  assert.equal(
    isDesktopAppWrapperCommand("/opt/homebrew/Cellar/python@3.15/3.15.2/Frameworks/Python.framework/Versions/3.15/Resources/Python.app/Contents/MacOS/Python -m http.server 8094"),
    false
  )
  assert.equal(isDesktopAppWrapperPage('<link rel="icon" href="/__acc_desk/icons/mark.svg"><h1>Starting Agent Command Center…</h1>'), true)
  assert.equal(isDesktopAppWrapperPage("<!doctype html><title>Command Center</title><div id=root></div>"), false)

  // Project with a desktop/mac wrapper on DEFAULT_DESK_PORT = 3084 beside a regular web port 3080.
  const accRepo = reactProject({ name: "agent-command-center-proto" })
  const macDir = path.join(accRepo, "desktop", "mac")
  fs.mkdirSync(macDir, { recursive: true })
  fs.writeFileSync(path.join(macDir, "launch-agent.mjs"), "export const DEFAULT_DESK_PORT = 3084\nexport const DEFAULT_APP_PORT = 3051\n")
  const deskScript = path.join(macDir, "desk-server.mjs")
  fs.writeFileSync(
    deskScript,
    [
      'import http from "node:http"',
      'const server = http.createServer((_req, res) => {',
      '  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })',
      '  res.end("<!doctype html><title>Agent Command Center</title><h1>Starting Agent Command Center…</h1>")',
      "})",
      'server.listen(0, "127.0.0.1", () => console.log(server.address().port))',
    ].join("\n")
  )
  assert.equal(isDesktopAppWrapperProjectPort(accRepo, 3084), true)
  assert.equal(isDesktopAppWrapperProjectPort(accRepo, 3080), false)

  const mainRepo = reactProject({ name: "agent-command-center" })
  const { spawn } = await import("node:child_process")
  const wrapperChild = spawn(process.execPath, [deskScript], { cwd: accRepo, stdio: ["ignore", "pipe", "ignore"] })
  const wrapperPort = await new Promise((resolve, reject) => {
    let buf = ""
    wrapperChild.stdout.on("data", (c) => {
      buf += String(c)
      const m = /^(\d+)/.exec(buf.trim())
      if (m) resolve(Number(m[1]))
    })
    wrapperChild.once("exit", (code) => reject(new Error(`wrapper exited ${code}`)))
  })
  const mainServer = await childServer(mainRepo, "Command Center")
  try {
    const wrappers = new Set()
    const scanned = await scanLocalApps({
      ports: [wrapperPort, mainServer.port],
      discover: { pids: [process.pid], ports: [] },
      wrapperPorts: wrappers,
    })
    assert.equal(scanned.some((row) => row.port === wrapperPort), false, "Mac desk wrapper showed up in scanLocalApps")
    assert.equal(scanned.some((row) => row.port === mainServer.port), true, "real sibling dev server was dropped")
    assert.equal(wrappers.has(wrapperPort), true, "wrapper port was not reported to caller")

    // Even if a stale wrapper entry already existed in prototypes.json or desk-names.json, /api/apps excludes it from apps and recent.
    const before = process.env.HOME
    process.env.HOME = fixture("home")
    const screen = await createStartScreen({
      host: "127.0.0.1",
      port: 0,
      log: () => {},
      deskNames: () => ({ [`${accRepo}|3084`]: "ACC Mac app (wraps main)" }),
      scan: async (opts) => {
        opts?.wrapperPorts?.add(wrapperPort)
        return [listed(mainRepo, mainServer.port), listed(accRepo, 3084)]
      },
    })
    try {
      rememberPrototype({ projectRoot: accRepo, appPort: 3084, usedAt: 9000 })
      rememberPrototype({ projectRoot: accRepo, appPort: wrapperPort, usedAt: 8000 })
      const res = await (await fetch(`${screen.url}/api/apps`)).json()
      assert.equal(res.apps.some((row) => row.port === 3084 || row.port === wrapperPort), false, "wrapper stayed in apps")
      assert.equal(res.recent.some((row) => row.port === 3084 || row.port === wrapperPort), false, "wrapper leaked into recent")
      assert.equal(res.apps.some((row) => row.port === mainServer.port), true)
    } finally {
      screen.close()
      process.env.HOME = before
    }
  } finally {
    wrapperChild.kill("SIGTERM")
    mainServer.close()
  }
})

await check("previously opened apps in ports.json, pages/, and desk-names.json recover into recent on their latest port and support actions", async () => {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  const { rememberPage } = await import("../runtime/last-pages.mjs")
  const { portsFile } = await import("../runtime/editor-ports.mjs")
  const fromPorts = reactProject({ name: "from-ports" })
  const fromPages = reactProject({ name: "from-pages" })
  const fromNames = reactProject({ name: "from-names" })
  const archivedDir = reactProject({ name: "archived-old" })
  const nonProject = fixture("not-a-proto")
  const runningDir = reactProject({ name: "running-now" })

  // ports.json has two historical ports for fromPorts: 3310 (older) then 3315 (latest).
  fs.mkdirSync(path.dirname(portsFile()), { recursive: true })
  fs.writeFileSync(
    portsFile(),
    JSON.stringify({
      [`${fromPorts}|3310`]: { proxyPort: 3600, wsPort: 3601 },
      [`${fromPorts}|3315`]: { proxyPort: 3602, wsPort: 3603 },
      [`${archivedDir}|3319`]: { proxyPort: 3604, wsPort: 3605 },
      [`${nonProject}|3320`]: { proxyPort: 3606, wsPort: 3607 },
    })
  )
  rememberPage({ port: 3325, projectRoot: fromPages, page: "/#/playground" })
  archivePrototype(prototypeKey(archivedDir, 3319), { projectRoot: archivedDir, appPort: 3319 })

  const screen = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    deskNames: () => ({
      [`${fromNames}|3330`]: "ACC · card stack",
      [`${runningDir}|3331`]: "Old port for running",
    }),
    scan: async () => [listed(runningDir, 3340)],
  })
  try {
    const res = await (await fetch(`${screen.url}/api/apps`)).json()
    const recentByRoot = new Map(res.recent.map((row) => [row.projectRoot, row]))
    assert.equal(recentByRoot.get(fromPorts)?.port, 3315, "fromPorts did not reflect its latest port from ports.json")
    assert.equal(recentByRoot.get(fromPages)?.port, 3325, "fromPages was not recovered from pages/")
    assert.equal(recentByRoot.get(fromNames)?.port, 3330, "fromNames was not recovered from desk-names.json")
    assert.equal(recentByRoot.get(fromNames)?.givenName, "ACC · card stack")
    assert.equal(recentByRoot.has(archivedDir), false, "archived prototype was resurrected from ports.json")
    assert.equal(recentByRoot.has(nonProject), false, "non-project folder leaked into recent")
    assert.equal(recentByRoot.has(runningDir), false, "running project's stale name port leaked into recent")
    // Live app inherited its unique stale desk-name from 3331 -> 3340.
    assert.equal(res.apps.find((row) => row.projectRoot === runningDir)?.givenName, "Old port for running")

    // Overflow actions (Archive) work on recovered historical apps and keep them archived.
    const arch = await json(`${screen.url}/api/prototypes/archive`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: prototypeKey(fromNames, 3330) }),
    })
    assert.equal(arch.status, 200)
    const afterArch = await (await fetch(`${screen.url}/api/apps`)).json()
    assert.equal(afterArch.recent.some((row) => row.projectRoot === fromNames), false, "archived historical app reappeared")
  } finally {
    screen.close()
    process.env.HOME = before
  }
})

await check("plain HTML prototypes sharing a static server port stay visible in recent and do not displace each other", async () => {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  const { rememberPage } = await import("../runtime/last-pages.mjs")
  const siteA = fixture("html-site-a")
  const siteB = fixture("html-site-b")
  fs.writeFileSync(path.join(siteA, "index.html"), "<!doctype html><title>Site A</title>")
  fs.writeFileSync(path.join(siteB, "index.html"), "<!doctype html><title>Site B</title>")
  rememberPrototype({ projectRoot: siteA, appPort: 4099, usedAt: 2000 })
  rememberPrototype({ projectRoot: siteB, appPort: 4099, usedAt: 1000 })
  rememberPage({ port: 4099, projectRoot: siteA, page: "/p/site-a/index.html" })
  rememberPage({ port: 4099, projectRoot: siteB, page: "/p/site-b/index.html" })

  const screen = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    deskNames: () => ({ [`${siteB}|4099`]: "Phil's skills & agents" }),
    scan: async () => [{ port: 4099, url: "http://127.0.0.1:4099", title: "Site A", projectRoot: siteA, packageName: null }],
  })
  try {
    const res = await (await fetch(`${screen.url}/api/apps`)).json()
    assert.equal(res.apps.some((row) => row.projectRoot === siteA && row.port === 4099), true)
    assert.equal(res.recent.some((row) => row.projectRoot === siteB && row.port === 4099), true, "sibling plain-HTML prototype on :4099 was dropped by busyPorts")

    // Starting both on :4099 runs two editors side by side without displacing the first.
    const startA = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:4099", projectRoot: siteA }),
    })
    assert.equal(startA.status, 200)
    const choiceA = await screen.nextChoice()
    screen.reportReady("http://127.0.0.1:3498", null, choiceA.id)

    const startB = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:4099", projectRoot: siteB }),
    })
    assert.equal(startB.status, 200)
    assert.equal(startB.body.replaced, null, "starting sibling plain-HTML site displaced the first editor on :4099")
    const choiceB = await screen.nextChoice()
    assert.equal(choiceB.replaces, null)
  } finally {
    screen.close()
    process.env.HOME = before
  }
})

await check("a prototype whose port changes updates its record, given name, and commands to the latest port without leaving a stale row", async () => {
  const before = process.env.HOME
  process.env.HOME = fixture("home")
  const { setPrototypeCommands } = await import("../runtime/prototypes.mjs")
  const dir = reactProject({ name: "movable" })
  const multiDir = reactProject({ name: "multi-server" })
  const storedNames = { [`${dir}|3120`]: "ACC · view architecture" }
  const old = rememberPrototype({ projectRoot: dir, appPort: 3120, devScript: "dev", usedAt: 1000 })
  setPrototypeCommands(old.key, { startServer: "npm run dev" })
  rememberPrototype({ projectRoot: multiDir, appPort: 3130, usedAt: 1000 })
  rememberPrototype({ projectRoot: multiDir, appPort: 3131, usedAt: 2000 })

  let scannedRows = [listed(dir, 3125), listed(multiDir, 3130), listed(multiDir, 3131)]
  const screen = await createStartScreen({
    host: "127.0.0.1",
    port: 0,
    log: () => {},
    deskNames: () => ({ ...storedNames }),
    saveDeskName: (k, v) => {
      if (v) storedNames[k] = v
      else delete storedNames[k]
    },
    scan: async () => scannedRows,
  })
  try {
    // 1. Live scan sees `dir` moved from 3120 -> 3125.
    const live = await (await fetch(`${screen.url}/api/apps`)).json()
    const movedRow = live.apps.find((row) => row.projectRoot === dir)
    assert.equal(movedRow?.port, 3125)
    assert.equal(movedRow?.givenName, "ACC · view architecture", "given name did not follow port change")
    assert.equal(movedRow?.commands?.startServer, "npm run dev", "saved commands did not follow port change")
    assert.equal(live.recent.some((row) => row.projectRoot === dir), false, "stale old port remained in recent while app ran on new port")
    // Multi-server folder keeps both live ports untouched.
    assert.equal(live.apps.filter((row) => row.projectRoot === multiDir).length, 2)

    // 2. Starting on new port 3128 moves the record again; once stopped, recent reflects ONLY 3128.
    scannedRows = []
    const started = await json(`${screen.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:3128", projectRoot: dir }),
    })
    assert.equal(started.status, 200)
    const choice = await screen.nextChoice()
    screen.reportStopped("stopped", choice.id)

    const afterStop = await (await fetch(`${screen.url}/api/apps`)).json()
    const recentForDir = afterStop.recent.filter((row) => row.projectRoot === dir)
    assert.equal(recentForDir.length, 1, "multiple ports stayed in recent for one prototype")
    assert.equal(recentForDir[0].port, 3128, "recent did not reflect the latest port after start")
    assert.equal(recentForDir[0].givenName, "ACC · view architecture")
    assert.equal(recentForDir[0].commands.startServer, "npm run dev")
    assert.equal(findPrototype(`${dir}|3120`), null)
    assert.equal(findPrototype(`${dir}|3125`), null)
  } finally {
    screen.close()
    process.env.HOME = before
  }
})

await check("on the page, shared-port HTML recent rows keep their own selection/name, deduplicate open desk tabs, and follow moved ports on refresh", async () => {
  const siteA = { port: 4099, url: "http://127.0.0.1:4099", title: "One Pager", projectRoot: "/p/one-pager", key: "/p/one-pager|4099", packageName: null, editor: null }
  const siteB = { ...recentRow(2), port: 4099, url: "http://127.0.0.1:4099", projectRoot: "/p/skills", name: "skills", givenName: "Phil's skills & agents", devScript: null, key: "/p/skills|4099" }
  const htmlSaidA = brokenProject("/p/one-pager", { hasPackageJson: false, packageName: null, devScripts: [], hasReact: false, framework: "html", hostFramework: "html" })
  const htmlSaidB = brokenProject("/p/skills", { hasPackageJson: false, packageName: null, devScripts: [], hasReact: false, framework: "html", hostFramework: "html" })
  let currentApps = [siteA]
  let currentRecent = [siteB]
  const dom = await mountPage([siteA], { "/p/one-pager": htmlSaidA, "/p/skills": htmlSaidB }, {}, {
    "/api/apps": () => ({ apps: currentApps, recent: currentRecent, archived: [] }),
    "/api/app-folder": () => ({ project: null, running: true }),
    "/api/start": () => ({ ok: true, id: "e99", existing: false, replaced: null, url: null }),
    "/api/status": (url) => (url.searchParams.get("id") ? { ready: false, editing: null, stopped: null } : statusOf([])),
  }, deskFrame([]))
  try {
    const { window } = dom
    const $ = (id) => window.document.getElementById(id)
    const keys = () => [...$("apps").children].map((item) => item.dataset.key)
    assert.deepEqual(keys(), ["/p/one-pager|4099", "/p/skills|4099"])

    // Open desk tab hides siteB from recent; closing it restores siteB.
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: "dezzi-desk:tabs", editors: [], apps: ["/p/skills|4099"] },
      origin: DESK,
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(keys(), ["/p/one-pager|4099"], "open desk tab stayed duplicated in recent")

    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: "dezzi-desk:tabs", editors: [], apps: [] },
      origin: DESK,
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(keys(), ["/p/one-pager|4099", "/p/skills|4099"])

    // Clicking siteB selects siteB (not siteA) and keeps siteB's folder.
    $("apps").children[1].click()
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal($("apps").children[1].querySelector(".app").getAttribute("aria-checked"), "true")
    assert.equal($("folder-path").value, "/p/skills")

    // When a refresh reports that the chosen prototype moved ports, #url and selection follow it.
    currentRecent = [{ ...siteB, port: 4105, url: "http://127.0.0.1:4105", key: "/p/skills|4105" }]
    window.dispatchEvent(new window.MessageEvent("message", { data: { type: "dezzi-desk:apps" }, origin: DESK }))
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal($("url").value, "http://127.0.0.1:4105")
    assert.equal($("apps").children[1].querySelector(".app").getAttribute("aria-checked"), "true")
  } finally {
    dom.window.close()
  }
})

app.close()
for (const dir of temporary) fs.rmSync(dir, { recursive: true, force: true })
fs.rmSync(SUITE_HOME, { recursive: true, force: true })
if (REAL_HOME === undefined) delete process.env.HOME
else process.env.HOME = REAL_HOME

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
