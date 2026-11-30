/**
 * What the editor's server keeps for its page (`server/host-state.mjs`): the
 * last report, and the command channel an outside agent's tools reach the page
 * through.
 *
 * The claims: a command waits for a page, is taken by exactly one poll, and is
 * answered to whoever waits for it, however late; a poll that a newer one
 * replaces, or whose page went away, takes nothing; a command nobody takes
 * expires and says so; the unsent brief is kept, typed and cut.
 *
 * Usage: node test/host-state-cases.mjs
 */

import assert from "node:assert/strict"

import { ANSWER_KEEP_MS, COMMAND_LIFE_MS, createHostState } from "../server/host-state.mjs"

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

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))

console.log("\nThe page's report")

await check("the report keeps what the page has not sent, typed and cut to 64 KB", () => {
  const host = createHostState()
  host.write({ url: "http://localhost:3000/", unsent: { count: 2, brief: "### 1. x\n### 2. y" } })
  assert.deepEqual(host.read().unsent, { count: 2, brief: "### 1. x\n### 2. y" })
  host.write({ unsent: { count: -3, brief: "—".repeat(40_000) } })
  const cut = host.read().unsent
  assert.equal(cut.count, 0, "a count that is not one was kept")
  assert.ok(Buffer.byteLength(cut.brief) <= 64 * 1024 + 3, `the brief was kept at ${Buffer.byteLength(cut.brief)} bytes`)
  host.write({ url: "x", unsent: "lots" })
  assert.equal(host.read().unsent, null, "an unsent of the wrong shape was kept")
})

console.log("\nCommands to the page")

await check("a command queued before the page polls is handed to the next poll, with its id", async () => {
  const host = createHostState()
  const id = host.enqueue({ kind: "select", selector: ".cta" })
  assert.match(id, /^cmd-/)
  const commands = await host.poll(1000)
  assert.deepEqual(commands, [{ id, kind: "select", selector: ".cta" }])
  assert.deepEqual(await host.poll(10), [], "a command was handed out twice")
})

await check("an open poll ends as soon as a command arrives", async () => {
  const host = createHostState()
  const start = Date.now()
  const waiting = host.poll(5000)
  await settle(20)
  const id = host.enqueue({ kind: "navigate", path: "/pricing" })
  const commands = await waiting
  assert.equal(commands[0].id, id)
  assert.ok(Date.now() - start < 1000, "the poll sat out its time with a command waiting")
})

await check("the answer reaches whoever waits, and a late waiter still reads it", async () => {
  const host = createHostState()
  const id = host.enqueue({ kind: "select", selector: "h1" })
  const waiting = host.waitFor(id, 2000)
  await host.poll(10)
  assert.equal(host.answer(id, { found: true, page: "/" }), true)
  assert.deepEqual(await waiting, { found: true, page: "/" })
  assert.deepEqual(await host.waitFor(id, 10), { found: true, page: "/" }, "an answer was gone for a second wait")
  assert.equal(host.answer(id, { found: false }), false, "a command was answered twice")
})

await check("a wait with no answer in time ends empty, and the command stays", async () => {
  const host = createHostState()
  const id = host.enqueue({ kind: "propose", selector: "h1", options: [] })
  assert.equal(await host.waitFor(id, 20), null)
  await host.poll(10)
  host.answer(id, { picked: "Roomy" })
  assert.deepEqual(await host.waitFor(id, 10), { picked: "Roomy" })
  assert.deepEqual(await host.waitFor("cmd-nope", 10), { unknown: true })
})

await check("a newer poll ends the older one with nothing, so a reload never loses a command", async () => {
  const host = createHostState()
  const old = host.poll(5000)
  const fresh = host.poll(5000)
  assert.deepEqual(await old, [], "the replaced poll was not ended")
  const id = host.enqueue({ kind: "select", selector: "h1" })
  assert.equal((await fresh)[0].id, id, "the newer poll did not get the command")
})

await check("a poll whose page went away takes nothing", async () => {
  const host = createHostState()
  const gone = new AbortController()
  const poll = host.poll(5000, gone.signal)
  gone.abort()
  assert.deepEqual(await poll, [])
  const id = host.enqueue({ kind: "select", selector: "h1" })
  assert.equal((await host.poll(10))[0].id, id, "the aborted poll took the command")
})

await check("a command nobody takes expires, and its waiter hears that", async () => {
  let clock = 1_000
  const host = createHostState({ now: () => clock })
  const id = host.enqueue({ kind: "select", selector: "h1" })
  const waiting = host.waitFor(id, 1000)
  clock += COMMAND_LIFE_MS + 1
  assert.deepEqual(await host.poll(0), [], "an expired command was handed out")
  assert.deepEqual(await waiting, { expired: true })
  clock += ANSWER_KEEP_MS + 1
  host.enqueue({ kind: "select", selector: "p" })
  assert.deepEqual(await host.waitFor(id, 0), { unknown: true }, "an expired command was kept for good")
})

await check("a command must have a kind and fit in 32 KB", () => {
  const host = createHostState()
  assert.equal(host.enqueue(null), null)
  assert.equal(host.enqueue({ selector: "h1" }), null)
  assert.equal(host.enqueue({ kind: "select", selector: "x".repeat(40_000) }), null)
})

await check("whether a page listens: polling now, or polled a moment ago", async () => {
  let clock = 0
  const host = createHostState({ now: () => clock })
  assert.equal(host.pageListening(), false)
  const poll = host.poll(1000)
  assert.equal(host.pageListening(), true)
  host.enqueue({ kind: "select", selector: "h1" })
  await poll
  clock += 1000
  assert.equal(host.pageListening(), true, "a page between two polls is still listening")
  clock += 10_000
  assert.equal(host.pageListening(), false)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
