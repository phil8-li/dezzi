/**
 * The engine socket, as the launcher fronts it (`routeEngineMessage`,
 * `routeEngineSocket` in runtime/launcher.mjs).
 *
 * Two changes are pinned here. The vendor's source-write verbs are refused
 * before its listener sees them — the handshake guard lets a client with no
 * Origin header through, so before this any local process could rewrite the
 * project through the vendor. And `getSiblings`, the vendor's one read the
 * editor still sends (layers drag, Arrange), is answered from `@babel/parser`
 * with the vendor's own rules, so jscodeshift never loads.
 */

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { PACKAGE_DIR } from "./host.mjs"

const launcher = await import(path.join(PACKAGE_DIR, "runtime/launcher.mjs"))
const { resolveConfig } = await import(path.join(PACKAGE_DIR, "config.mjs"))
const { WebSocket, WebSocketServer } = await import("ws")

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

const WRITE_VERBS = ["reorder", "undo", "updateProperty", "updateProperties", "updateText", "commitBatch", "revertChanges"]

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-siblings-")))
const FIXTURE = `import { Card } from "./card"
import * as UI from "./ui"

type Props = { open: boolean; items: string[]; mode?: "a" | "b" }

export function Panel({ open, items, mode }: Props) {
  const label = <span>label</span>
  return (
    <section className="panel">
      <Header title="Panel" />
      {open && <Card.Body />}
      {open && <Card />}
      {mode === "a" ? <Alpha /> : <Beta />}
      {mode ? "text" : <Beta />}
      {items.map((item) => <li key={item}>{item}</li>)}
      text between
      <UI.Footer.Bar />
      <svg:rect />
      <>
        <First />
        {open && <Second />}
        <Third></Third>
      </>
      <div><b>one line</b><i>two</i></div>
      <Wrapper icon={<Star />}>
        <Inner />
      </Wrapper>
    </section>
  )
}

export const Fragmented = () => (
  <>
    <A />
    {false || <B />}
    {null ?? <C />}
  </>
)
`
const fixture = path.join(root, "src", "panel.tsx")
fs.mkdirSync(path.dirname(fixture), { recursive: true })
fs.writeFileSync(fixture, FIXTURE)
const jsxFixture = path.join(root, "src", "list.jsx")
fs.writeFileSync(jsxFixture, `export default function List({ on }) {
  return <ul>
    <li>one</li>
    {on && <Item />}
    {on ? <Item /> : null}
  </ul>
}
`)
fs.writeFileSync(path.join(root, "src", "broken.tsx"), "export const X = () => <div><span></div>\n")
fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "siblings-fixture", private: true }))
// Things outside the editable source the vendor's own gates let through: a
// secret, a symlink to a file outside the project, a barrel that re-exports
// from outside it, and a file too big to parse on the socket's thread.
fs.writeFileSync(path.join(root, ".env"), "SECRET=hunter2\n")
const outside = `${root}-outside.tsx`
fs.writeFileSync(outside, "export const Outside = () => <div />\n")
fs.symlinkSync(outside, path.join(root, "src", "link.tsx"))
fs.writeFileSync(path.join(root, "src", "index.ts"), `export { Outside } from "../../${path.basename(root)}-outside"\n`)
const huge = path.join(root, "src", "huge.tsx")
fs.writeFileSync(huge, `export const H = () => (\n  <div>\n    <b />\n  </div>\n)\n${"// pad\n".repeat(300_000)}`)
const config = resolveConfig({}, { cwd: root })

try {
  await check("getSiblings answers the vendor's lines on a TSX fixture (elements, &&, ternary, fragment)", async () => {
    // The vendor's own `getSiblings`, loaded as it ships: the parity reference.
    const vendorTransform = createRequire(path.join(PACKAGE_DIR, "package.json")).resolve("react-rewrite-cli/dist/transform.js")
    const { getSiblings } = await import(pathToFileURL(vendorTransform).href)
    const lines = FIXTURE.split("\n").length
    let answered = 0
    for (let line = 1; line <= lines; line += 1) {
      let expected
      try {
        expected = getSiblings(fixture, line)
      } catch {
        expected = []
      }
      const actual = launcher.readSiblings(config, fixture, line)
      assert.deepEqual(actual, expected, `line ${line}`)
      if (expected.length > 0) answered += 1
    }
    // Not a vacuous match: the section and both fragments have children.
    assert.equal(answered, 3)
    // The vendor's quirk, kept: the LAST element opening on the line wins, so
    // a one-line `<div><b/><i/></div>` answers for `<i>`, and a wrapper
    // with `icon={<Star />}` answers for the star. Both have no children.
    assert.deepEqual(launcher.readSiblings(config, fixture, 24), [])
    assert.deepEqual(launcher.readSiblings(config, fixture, 25), [])
    // A .jsx file, which the vendor read with its plain Babel parser.
    for (let line = 1; line <= 6; line += 1) {
      let expected
      try {
        expected = getSiblings(jsxFixture, line)
      } catch {
        expected = []
      }
      assert.deepEqual(launcher.readSiblings(config, jsxFixture, line), expected, `jsx line ${line}`)
    }
    assert.equal(launcher.readSiblings(config, jsxFixture, 2).length, 3)
    const section = launcher.readSiblings(config, fixture, 9)
    assert.deepEqual(section.map((entry) => entry.componentName), [
      "Header", "Unknown", "Card", "Alpha", "undefined.Bar", "Unknown", "div", "Wrapper",
    ])
  })

  await check("getSiblings refuses what the vendor's path gate refused, as an empty list", () => {
    assert.deepEqual(launcher.readSiblings(config, "/etc/passwd", 1), [])
    assert.deepEqual(launcher.readSiblings(config, "../outside.tsx", 1), [])
    assert.deepEqual(launcher.readSiblings(config, path.join(root, "package.json"), 1), [])
    assert.deepEqual(launcher.readSiblings(config, fixture, "9"), [], "a line sent as a string matches nothing")
    // A line that cannot match is refused before the file is read and parsed.
    const readFileSync = fs.readFileSync
    let reads = 0
    fs.readFileSync = (...args) => {
      reads += 1
      return readFileSync(...args)
    }
    try {
      for (const line of [9.5, 0, -1, "9", null]) assert.deepEqual(launcher.readSiblings(config, fixture, line), [])
    } finally {
      fs.readFileSync = readFileSync
    }
    assert.equal(reads, 0, "a line that is not a positive integer still read the file")
    assert.deepEqual(launcher.readSiblings(config, 7, 9), [])
    assert.deepEqual(launcher.readSiblings(config, `${fixture}${"/.".repeat(3000)}`, 9), [], "an overlong path")
    assert.deepEqual(launcher.readSiblings(config, path.join(root, "src", "link.tsx"), 1), [], "a symlink out of the project")
    assert.ok(fs.statSync(huge).size > 2_000_000)
    assert.deepEqual(launcher.readSiblings(config, huge, 2), [], "a file over the size cap is not parsed")
    assert.deepEqual(launcher.readSiblings(config, fixture, 2), [], "no element on the line")
    assert.ok(Array.isArray(launcher.readSiblings(config, path.join(root, "src", "broken.tsx"), 1)))
    // A Vite module path, as the browser knows it, is read against the root.
    assert.equal(launcher.readSiblings(config, "/src/panel.tsx", 9).length, 8)
  })

  await check("a write verb on the engine socket never reaches the vendor", () => {
    for (const type of WRITE_VERBS) {
      assert.deepEqual(launcher.routeEngineMessage(config, JSON.stringify({ type, file: fixture })), { refuse: type })
      assert.deepEqual(launcher.routeEngineMessage(config, Buffer.from(`{ "type" : "${type}" }`)), { refuse: type })
    }
    // Messages the vendor's listener throws on (outside its own try), which
    // ended the editor process: dropped, not forwarded.
    assert.ok(launcher.routeEngineMessage(config, "null").drop)
    assert.ok(launcher.routeEngineMessage(config, '{"type":"fileStat"}').drop)
    assert.ok(launcher.routeEngineMessage(config, '{"type":"fileStat","filePath":7}').drop)
    assert.deepEqual(launcher.routeEngineMessage(config, Object.create(null)).forward, Object.create(null))
    const ping = Buffer.from('{"type":"ping"}')
    assert.equal(launcher.routeEngineMessage(config, ping).forward, ping, "untouched traffic is forwarded as is")
    assert.equal(launcher.routeEngineMessage(config, "not json").forward, "not json")
    const encoded = launcher.routeEngineMessage(config, JSON.stringify({ type: "custom", filePath: "/a%20b/c.tsx" }))
    assert.equal(JSON.parse(String(encoded.forward)).filePath, "/a b/c.tsx")
    const siblings = launcher.routeEngineMessage(
      config,
      JSON.stringify({ type: "getSiblings", filePath: fixture.replaceAll(" ", "%20"), parentLine: 9 })
    )
    assert.equal(siblings.reply.type, "siblingsList")
    assert.equal(siblings.reply.siblings.length, 8)
  })

  await check("discoverFile reaches the vendor only with an identifier, so no grep flag or regex gets through", () => {
    const route = (componentName) => launcher.routeEngineMessage(config, JSON.stringify({ type: "discoverFile", componentName }))
    for (const name of ["Panel", "_private", "Card2", "a".repeat(128)]) {
      assert.ok(route(name).forward, `${name} is a component name`)
    }
    for (const name of [
      "-f/etc/passwd", // an option before grep's pattern
      "--include=*.env",
      "-e",
      "(a+)+$", // a pattern that backtracks on every matched line
      ".*", // matches every line, then every barrel is followed
      "Foo|Bar",
      "Card.Body",
      "Foo$",
      "a".repeat(129),
      "",
      "Panel\n",
    ]) {
      assert.deepEqual(route(name).reply, { type: "discoverFileResult", componentName: name, filePath: null }, JSON.stringify(name))
    }
    for (const name of [7, null, ["Panel"], { toString: "Panel" }]) {
      assert.deepEqual(route(name).reply, { type: "discoverFileResult", componentName: "", filePath: null }, JSON.stringify(name))
    }
    assert.deepEqual(launcher.routeEngineMessage(config, '{"type":"discoverFile"}').reply.filePath, null)
  })

  await check("fileStat is answered through the getSiblings gate: no secret, symlink target or outside file", () => {
    const stat = (filePath) => launcher.routeEngineMessage(config, JSON.stringify({ type: "fileStat", filePath })).reply
    const real = stat(fixture)
    assert.equal(real.type, "fileStatResult")
    assert.equal(real.size, fs.statSync(fixture).size)
    assert.equal(real.mtime, fs.statSync(fixture).mtimeMs)
    assert.equal(stat("/src/panel.tsx").size, real.size, "a Vite module path")
    assert.equal(stat(fixture.replaceAll("/", "%2F")).size, real.size, "a percent-encoded path")
    for (const filePath of [
      path.join(root, ".env"),
      ".env",
      path.join(root, "src", "link.tsx"),
      outside,
      "../outside.tsx",
      "/etc/passwd",
      path.join(root, "src"),
      `${fixture}${"/.".repeat(3000)}`,
    ]) {
      assert.deepEqual(stat(filePath), { type: "fileStatResult", filePath, mtime: 0, size: 0 }, filePath)
    }
  })

  await check("a discoverFileResult the vendor sends with a path outside the editable source becomes null", () => {
    const result = (filePath) => JSON.stringify({ type: "discoverFileResult", componentName: "Outside", filePath })
    assert.equal(launcher.gateDiscoveredFile(config, result("src/panel.tsx")), result("src/panel.tsx"))
    assert.equal(launcher.gateDiscoveredFile(config, result(null)), result(null))
    for (const filePath of [`../${path.basename(outside)}`, "src/link.tsx", ".env", "/etc/passwd"]) {
      assert.equal(JSON.parse(launcher.gateDiscoveredFile(config, result(filePath))).filePath, null, filePath)
    }
    const other = JSON.stringify({ type: "siblingsList", siblings: [] })
    assert.equal(launcher.gateDiscoveredFile(config, other), other)
  })

  await check("over a real socket, a client with no Origin header cannot write, and getSiblings is answered in order", async () => {
    const restore = launcher.routeEngineSocket(WebSocketServer, config)
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
    const reachedVendor = []
    try {
      await new Promise((resolve) => server.once("listening", resolve))
      server.on("connection", (socket) => {
        // Server to client: a client socket (the CDP connection is one) shares
        // the class but is not the engine's, so these reach its listener.
        socket.send(JSON.stringify({ type: "commitBatch", operations: [] }))
        socket.send(JSON.stringify({ type: "getSiblings", filePath: fixture, parentLine: 9 }))
        // Stands in for the vendor's listener, registered the way it does it.
        socket.on("message", (data) => {
          const message = JSON.parse(String(data))
          reachedVendor.push(message.type)
          if (message.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
          if (message.type === "getSiblings") socket.send(JSON.stringify({ type: "siblingsList", siblings: ["vendor"] }))
        })
      })
      const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
      const replies = []
      // Listening before the handshake ends: the server writes on connection.
      const done = new Promise((resolve) => {
        client.on("message", (data) => {
          const message = JSON.parse(String(data))
          replies.push(message)
          if (message.type === "pong") resolve()
        })
      })
      await new Promise((resolve, reject) => {
        client.once("error", reject)
        client.once("open", resolve)
      })
      for (const type of WRITE_VERBS) client.send(JSON.stringify({ type, file: fixture, operations: [] }))
      client.send(JSON.stringify({ type: "getSiblings", filePath: fixture, parentLine: 9 }))
      client.send(JSON.stringify({ type: "getSiblings", filePath: fixture, parentLine: 19 }))
      client.send(JSON.stringify({ type: "ping" }))
      await done
      client.close()
      assert.deepEqual(reachedVendor, ["ping"])
      assert.deepEqual(replies.map((message) => message.type), ["commitBatch", "getSiblings", "siblingsList", "siblingsList", "pong"])
      assert.equal(replies[2].siblings.length, 8)
      assert.deepEqual(replies[3].siblings.map((entry) => entry.componentName), ["First", "Second", "Third"])
    } finally {
      restore()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  await check("the vendor's own engine server, as the launcher fronts it, writes nothing, answers getSiblings without jscodeshift, leaks no path or size outside the source and survives malformed messages", () => {
    // A fresh process (the parity case above loaded the vendor's jscodeshift
    // here) that loads the vendor's server.js the way launch() does: the
    // transform stand-in first, the router on the vendor's own \`ws\`, then
    // \`createSketchServer\`, kept on loopback. The vendor takes its project
    // root from the working directory, so the child runs in the fixture root.
    const probe = `
      import fs from "node:fs"
      import module, { createRequire } from "node:module"
      import net from "node:net"
      import path from "node:path"
      import { pathToFileURL } from "node:url"
      const launcher = await import(pathToFileURL(${JSON.stringify(path.join(PACKAGE_DIR, "runtime/launcher.mjs"))}).href)
      const { deferVendorTransform } = await import(pathToFileURL(${JSON.stringify(path.join(PACKAGE_DIR, "runtime/vendor-lazy.mjs"))}).href)
      const { resolveConfig } = await import(pathToFileURL(${JSON.stringify(path.join(PACKAGE_DIR, "config.mjs"))}).href)
      const config = resolveConfig({}, { cwd: ${JSON.stringify(root)} })
      const fixture = ${JSON.stringify(fixture)}
      const vendorEntry = launcher.resolveVendor(config).entry
      const listen = net.Server.prototype.listen
      net.Server.prototype.listen = function (port, host, ...rest) {
        return typeof port === "number" ? listen.call(this, port, "127.0.0.1", ...rest) : listen.call(this, port, host, ...rest)
      }
      const release = deferVendorTransform(vendorEntry)
      const ws = await import(pathToFileURL(createRequire(vendorEntry).resolve("ws")).href)
      const WebSocketServer = ws.WebSocketServer ?? ws.default.WebSocketServer
      const WebSocket = ws.WebSocket ?? ws.default.WebSocket
      launcher.routeEngineSocket(WebSocketServer, config)
      const { createSketchServer } = await import(pathToFileURL(path.join(path.dirname(vendorEntry), "server.js")).href)
      release()
      const engine = createSketchServer({ port: 0 })
      await new Promise((resolve) => engine.wss.once("listening", resolve))
      const before = fs.readFileSync(fixture, "utf8")
      // No Origin header: the handshake guard lets this client through.
      const client = new WebSocket("ws://127.0.0.1:" + engine.wss.address().port)
      const seen = []
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no pong: " + seen.map((m) => m.type).join(", "))), 10000)
        client.on("error", reject)
        client.on("open", () => {
          client.send("null")
          client.send(JSON.stringify({ type: "fileStat" }))
          client.send(JSON.stringify({ type: "reorder", filePath: fixture, fromLine: 10, toLine: 12 }))
          client.send(JSON.stringify({ type: "updateText", filePath: fixture, lineNumber: 10, originalText: "", newText: "x" }))
          client.send(JSON.stringify({
            type: "commitBatch",
            operations: [{ op: "updateClass", file: fixture, line: 9, col: 5, tagName: "section", className: "panel",
              updates: [{ tailwindPrefix: "p", tailwindToken: "6", value: "24px" }] }],
          }))
          client.send(JSON.stringify({ type: "getSiblings", filePath: fixture, parentLine: 9 }))
          client.send(JSON.stringify({ type: "fileStat", filePath: path.join(${JSON.stringify(root)}, ".env") }))
          client.send(JSON.stringify({ type: "fileStat", filePath: path.join(${JSON.stringify(root)}, "src", "link.tsx") }))
          client.send(JSON.stringify({ type: "discoverFile", componentName: "-e" }))
          client.send(JSON.stringify({ type: "discoverFile", componentName: "Outside" }))
          client.send(JSON.stringify({ type: "discoverFile", componentName: "Panel" }))
        })
        client.on("message", (data) => {
          const message = JSON.parse(String(data))
          seen.push(message)
          // discoverFile greps asynchronously: the last one answered ends it.
          if (message.type === "discoverFileResult" && message.componentName === "Panel") client.send(JSON.stringify({ type: "ping" }))
          if (message.type === "pong") { clearTimeout(timer); resolve() }
        })
      })
      // The vendor's writers are queued and asynchronous: give them time.
      await new Promise((resolve) => setTimeout(resolve, 500))
      client.close()
      engine.close()
      const cache = Object.keys(createRequire(import.meta.url).cache)
      console.log(JSON.stringify({
        types: seen.map((m) => m.type).filter((type) => type !== "tailwindTokens"),
        siblings: seen.find((m) => m.type === "siblingsList")?.siblings.length ?? -1,
        stats: seen.filter((m) => m.type === "fileStatResult").map((m) => m.size),
        discovered: Object.fromEntries(seen.filter((m) => m.type === "discoverFileResult").map((m) => [m.componentName, m.filePath])),
        unchanged: fs.readFileSync(fixture, "utf8") === before,
        hooks: typeof module.registerHooks === "function",
        jscodeshift: cache.filter((key) => /[\\\\/]jscodeshift[\\\\/]/.test(key)).length,
      }))
      process.exit(0)
    `
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, HOME: root },
      timeout: 30_000,
    })
    assert.equal(result.status, 0, result.stderr || "the editor-side process ended")
    const outcome = JSON.parse(result.stdout.trim().split("\n").pop())
    assert.deepEqual(
      outcome.types.filter((type) => type !== "discoverFileResult"),
      ["siblingsList", "fileStatResult", "fileStatResult", "pong"],
      "only the answers and the pong come back"
    )
    assert.equal(outcome.siblings, 8)
    assert.deepEqual(outcome.stats, [0, 0], "the secret's and the symlink target's sizes stay unsaid")
    assert.deepEqual(outcome.discovered, { "-e": null, Outside: null, Panel: "src/panel.tsx" })
    assert.equal(outcome.unchanged, true, "a refused write changed the file")
    // deferVendorTransform is a documented no-op before Node 22.15.
    if (outcome.hooks) assert.equal(outcome.jscodeshift, 0, "jscodeshift is in the require cache")
  })
} finally {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(outside, { force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
