/**
 * The port-rebind matcher (runtime/port-rebind.mjs): which app a stopped tab
 * follows when its dev server answers on another port.
 *
 * Pure: no ports, no folders, no HOME. Every input is stated in the case.
 *
 * Usage: node test/port-rebind-cases.mjs
 */

import assert from "node:assert/strict"

import { matchMovedApp } from "../runtime/port-rebind.mjs"

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const shop = { folder: "/p/shop", port: 3000, packageName: "shop", folderExists: true }

console.log("\nstrong: the tab's folder on one new port")

check("a stale tab whose folder answers on exactly one other port matches strong", () => {
  const match = matchMovedApp({
    tab: shop,
    candidates: [
      { folder: "/p/docs", port: 3001, packageName: "docs" },
      { folder: "/p/shop", port: 3002, packageName: "shop" },
    ],
    tabs: [shop],
  })
  assert.deepEqual(match, { tier: "strong", automatic: true, folder: "/p/shop", port: 3002 })
})

check("one server listed twice is one port, still strong", () => {
  const twice = { folder: "/p/shop", port: 3002, packageName: "shop" }
  assert.equal(matchMovedApp({ tab: shop, candidates: [twice, { ...twice }], tabs: [shop] }).tier, "strong")
})

check("the folder on two new ports is no match: the tab cannot tell which", () => {
  const match = matchMovedApp({
    tab: shop,
    candidates: [
      { folder: "/p/shop", port: 3002, packageName: "shop" },
      { folder: "/p/shop", port: 3004, packageName: "shop" },
    ],
    tabs: [shop],
  })
  assert.deepEqual(match, { tier: "none", automatic: false })
})

/*
 * Review B1: a folder can run two apps, a front end and its agent server, or
 * Storybook. The front end stopping is no reason to send its tab, and its
 * name, to the other one.
 */
check("a stopped tab does not follow its folder's other app that another tab holds", () => {
  const server = { folder: "/p/shop", port: 4000, packageName: "shop" }
  const match = matchMovedApp({ tab: shop, candidates: [server], tabs: [shop, server] })
  assert.deepEqual(match, { tier: "none", automatic: false })
})

check("a stopped tab does not follow its folder's other app that DesignLayer has a record of", () => {
  const storybook = { folder: "/p/shop", port: 6006, packageName: "shop" }
  const match = matchMovedApp({ tab: shop, candidates: [storybook], tabs: [shop], known: [{ folder: "/p/shop", port: 3000 }, { folder: "/p/shop", port: 6006 }] })
  assert.deepEqual(match, { tier: "none", automatic: false })
})

check("beside the folder's known other app, its one unknown new port is still the moved app", () => {
  const match = matchMovedApp({
    tab: shop,
    candidates: [
      { folder: "/p/shop", port: 4000, packageName: "shop" },
      { folder: "/p/shop", port: 3001, packageName: "shop" },
    ],
    tabs: [shop, { folder: "/p/shop", port: 4000, packageName: "shop" }],
    known: [{ folder: "/p/shop", port: 3000 }, { folder: "/p/shop", port: 4000 }],
  })
  assert.deepEqual(match, { tier: "strong", automatic: true, folder: "/p/shop", port: 3001 })
})

check("the tab's own port is never a new one", () => {
  const match = matchMovedApp({ tab: shop, candidates: [{ folder: "/p/shop", port: 3000, packageName: "shop" }], tabs: [shop] })
  assert.equal(match.tier, "none")
})

console.log("\nmedium: one stale tab, one new app, by package name")

check("an app the scan could not name a folder for is never followed", () => {
  // The start screen sends no package name for such a row, and a name alone
  // would be the weak case anyway.
  const moved = { ...shop, folderExists: false }
  assert.equal(matchMovedApp({ tab: moved, candidates: [{ folder: null, port: 3005, packageName: null }], tabs: [moved] }).tier, "none")
  assert.equal(matchMovedApp({ tab: moved, candidates: [{ folder: null, port: 3005, packageName: "shop" }], tabs: [moved] }).automatic, false)
})

check("a tab whose folder was moved follows the one new app of its name to the new folder", () => {
  const moved = { ...shop, folderExists: false }
  const match = matchMovedApp({ tab: moved, candidates: [{ folder: "/p/shop-renamed", port: 3006, packageName: "shop" }], tabs: [moved], known: [{ folder: "/p/shop", port: 3000 }] })
  assert.deepEqual(match, { tier: "medium", automatic: true, folder: "/p/shop-renamed", port: 3006 })
})

check("a tab whose folder was removed never follows a checkout DesignLayer already knows", () => {
  // A removed worktree beside a sibling worktree of the same package: the
  // sibling was opened before, so it is another checkout, not the renamed one.
  const moved = { ...shop, folderExists: false }
  const match = matchMovedApp({
    tab: moved,
    candidates: [{ folder: "/p/shop-sibling", port: 3006, packageName: "shop" }],
    tabs: [moved],
    known: [{ folder: "/p/shop", port: 3000 }, { folder: "/p/shop-sibling", port: 5173 }],
  })
  assert.equal(match.tier, "weak")
  assert.equal(match.automatic, false)
})

check("two stale tabs of one name never match above weak", () => {
  const moved = { ...shop, folderExists: false }
  const other = { folder: "/p/shop-copy", port: 3010, packageName: "shop" }
  const match = matchMovedApp({ tab: moved, candidates: [{ folder: "/p/shop-renamed", port: 3005, packageName: "shop" }], tabs: [moved, other] })
  assert.equal(match.tier, "weak")
  assert.equal(match.automatic, false)
})

check("two new apps of one name never match above weak", () => {
  const moved = { ...shop, folderExists: false }
  const match = matchMovedApp({
    tab: moved,
    candidates: [
      { folder: "/p/shop-a", port: 3005, packageName: "shop" },
      { folder: "/p/shop-b", port: 3007, packageName: "shop" },
    ],
    tabs: [moved],
  })
  assert.equal(match.tier, "weak")
  assert.equal(match.automatic, false)
})

check("an app another tab already holds is not new", () => {
  const held = { folder: "/p/shop-renamed", port: 3006, packageName: "shop" }
  const moved = { ...shop, folderExists: false }
  const match = matchMovedApp({ tab: moved, candidates: [held], tabs: [moved, held] })
  assert.deepEqual(match, { tier: "none", automatic: false })
})

console.log("\nweak: a name and nothing more")

check("two copies with one package name never match above weak", () => {
  // The template-copy case: /p/shop is still on disk, and /p/shop-copy is
  // another checkout of the same template, running now on another port.
  const match = matchMovedApp({ tab: shop, candidates: [{ folder: "/p/shop-copy", port: 3001, packageName: "shop" }], tabs: [shop] })
  assert.deepEqual(match, { tier: "weak", automatic: false, folder: "/p/shop-copy", port: 3001 })
})

check("a tab with no package name matches by folder only", () => {
  const bare = { ...shop, packageName: null }
  assert.equal(matchMovedApp({ tab: bare, candidates: [{ folder: null, port: 3005, packageName: null }], tabs: [bare] }).tier, "none")
})

check("nothing to match, or a broken ask, is none", () => {
  assert.deepEqual(matchMovedApp({ tab: shop, candidates: [], tabs: [shop] }), { tier: "none", automatic: false })
  assert.deepEqual(matchMovedApp({}), { tier: "none", automatic: false })
  assert.deepEqual(matchMovedApp({ tab: { folder: "/p/shop", port: 0 } }), { tier: "none", automatic: false })
  assert.deepEqual(matchMovedApp(), { tier: "none", automatic: false })
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
