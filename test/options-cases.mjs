/**
 * Cases for the options subsystem: the Leva inventory bridge, the
 * null-prototype guard on page-supplied keys, and baseline persistence.
 *
 * No browser and no servers. The inventory bridge is exercised against a
 * stubbed `window.__STORE` inside jsdom, and baseline persistence is checked
 * against the *real* server normaliser rather than a copy of it, because the
 * failure this guards against is precisely the normaliser silently dropping a
 * field the client added.
 *
 * Usage: node dezzi/test/options-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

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

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

/**
 * Does this sentence hand the reader something to DO?
 *
 * Deliberately not a match on the copy. Every empty and error state in this
 * subsystem is expected to keep getting better written, and an assertion that
 * pins the words is one that has to be edited each time it does — which teaches
 * the next person to change the test rather than read it. What must NOT change
 * is that the sentence names an action, so that is the whole of what is
 * checked: an imperative verb opening a clause.
 */
const RECOVERY =
  /(?:^|[.;\u2014]\s+)(Open|Reload|Select|Press|Start|Check|Navigate|Install|Add|Style|Pick|Try|Clear|Interact|Paste|Type|Run|Set|Restyle|Reselect|Apply|Save|Publish)\b/

/** A sentence with a stack trace or an HTTP status in it is addressed to nobody. */
const RAW_DIAGNOSTIC = /TypeError|ReferenceError|\bError:|\bHTTP \d|\[object /

/** Loads a TypeScript module through the bundler this package already uses. */
async function load(relativePath) {
  const { build } = await import("esbuild")
  const bundled = await build({
    entryPoints: [path.join(PACKAGE_DIR, relativePath)],
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  const source = Buffer.from(bundled.outputFiles[0].text).toString("base64")
  return import(`data:text/javascript;base64,${source}`)
}

/** The shape leva's `Store.getData()` returns, reduced to what we read. */
function stubStore(data, visiblePaths) {
  const writes = []
  return {
    writes,
    getData: () => data,
    getVisiblePaths: () => visiblePaths,
    setValueAtPath(pathName, value) {
      if (pathName === "Broken.control") throw new Error("Selected value doesn't match")
      writes.push([pathName, value])
    },
  }
}

const SAMPLE = {
  "Overview.Hover.hoverPreset": {
    type: "SELECT",
    label: "preset",
    value: "Lift",
    settings: { keys: ["None", "Lift", "Tilt 3D"], values: ["None", "Lift", "Tilt 3D"] },
  },
  "Overview.Hover.hoverScale": {
    type: "NUMBER",
    label: "scale",
    value: 1.02,
    settings: { min: 1, max: 1.2, step: 0.01 },
  },
  // Ten of these share one schema in project-shell and are disambiguated with
  // trailing zero-width spaces, so the label needs normalising to be matched.
  "Overview.Hover.save": { type: "BUTTON", label: "save as default​​", value: null },
  "Overview.Analytics.chart types.barWidth": { type: "NUMBER", label: "bar width", value: 12 },
  "Sidebar.Width.collapsed": { type: "BOOLEAN", label: "collapsed", value: false },
}
const SAMPLE_VISIBLE = [
  "Overview.Hover.hoverPreset",
  "Overview.Hover.hoverScale",
  "Overview.Hover.save",
  "Sidebar.Width.collapsed",
]

/** Long enough for the filter (`FILTER_FROM`), and one of every kind of row. */
const MANY = {
  ...SAMPLE,
  "Theme.accent": { type: "COLOR", label: "accent", value: "#4f46e5" },
  "Theme.title": { type: "STRING", label: "title", value: "Turn your retail data into an app" },
  "Theme.surface": {
    type: "SELECT",
    label: "surface",
    value: "#ffffff",
    settings: { keys: ["Paper", "Ink"], values: ["#ffffff", "#111111"] },
  },
  "Theme.density": {
    type: "SELECT",
    label: "density",
    value: 3,
    settings: {
      keys: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
      values: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    },
  },
  "Theme.offset": { type: "VECTOR2D", label: "offset", value: { x: 1, y: 2 } },
}
const MANY_VISIBLE = [...SAMPLE_VISIBLE, ...Object.keys(MANY).filter((key) => key.startsWith("Theme."))]

async function inventoryCases() {
  console.log("\nInventory bridge")

  // A real URL, so history.pushState can move it (the list follows the page).
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.Element = dom.window.Element
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.__DEZZI_CONFIG__ = {
    controls: {
      leva: {
        storeGlobal: "__STORE",
        sourceDefaults: true,
        bindings: [
          {
            pathPattern: "Overview.Hover.*",
            selectors: ["[data-card]"],
            relationship: "spacing within",
            defaultGroup: "Card hover",
            defaultKey: null,
          },
        ],
      },
    },
  }
  const inventory = await load("src/options/inventory.ts")

  check("no __STORE reports an empty state instead of throwing", () => {
    delete dom.window.__STORE
    const result = inventory.readInventory()
    assert.equal(result.available, false)
    assert.match(result.reason, /shows your design options/)
  })

  /*
   * These four sentences ARE the Built controls tab in every state but the
   * working one. A reader who opens the browser and finds them has no list to
   * read and no control to press, so the sentence is the entire surface — and
   * one that only says the list is empty leaves them to guess whether the tab is
   * broken, whether the app is, or whether they opened the wrong thing.
   */
  check("every reason the controls tab can give names a way forward", () => {
    const reasons = []
    const config = globalThis.__DEZZI_CONFIG__

    delete dom.window.__STORE
    reasons.push(["a configured store that is absent", inventory.readInventory().reason])

    globalThis.__DEZZI_CONFIG__ = {}
    reasons.push(["a host with no Leva at all", inventory.readInventory().reason])
    globalThis.__DEZZI_CONFIG__ = config

    dom.window.__STORE = stubStore({}, [])
    reasons.push(["a store with no controls", inventory.readInventory().reason])

    // The thrown branch is the one that used to print `String(error)` into the
    // tab. The value still has to go somewhere a maintainer can read it, so the
    // warn is expected rather than merely tolerated.
    const warn = console.warn
    const warned = []
    console.warn = (...args) => warned.push(args)
    try {
      dom.window.__STORE = {
        getData() {
          throw new TypeError("Cannot read properties of undefined")
        },
        getVisiblePaths: () => [],
        setValueAtPath: () => {},
      }
      reasons.push(["a store that threw", inventory.readInventory().reason])
    } finally {
      console.warn = warn
    }
    assert.equal(warned.length, 1, "the thrown value was swallowed instead of logged")

    for (const [state, reason] of reasons) {
      assert.match(reason, RECOVERY, `${state} tells the reader nothing to do: ${reason}`)
      assert.doesNotMatch(
        reason,
        RAW_DIAGNOSTIC,
        `${state} shows a designer a diagnostic: ${reason}`
      )
    }
  })

  check("the tab calls the thing one name in every state it can be in", () => {
    const config = globalThis.__DEZZI_CONFIG__
    delete dom.window.__STORE
    const absent = inventory.readInventory().reason
    globalThis.__DEZZI_CONFIG__ = {}
    const unwired = inventory.readInventory().reason
    globalThis.__DEZZI_CONFIG__ = config
    dom.window.__STORE = stubStore({}, [])
    const empty = inventory.readInventory().reason

    // It was "the configured Leva store" in one branch and "a Leva control
    // integration" in the other, which reads as two different subsystems being
    // missing rather than one thing described twice. The vendor's name is out
    // of all of them now — the designer reading this did not choose the library
    // and cannot see it in the product — so the check is that the one name they
    // ARE given is the same name every time.
    for (const reason of [absent, unwired, empty]) {
      assert.match(reason, /design options/)
      assert.doesNotMatch(reason, /leva/i, `the vendor's name reaches a designer: ${reason}`)
    }
    assert.notEqual(absent, unwired, "the two states collapsed into one sentence")
  })

  /*
   * The pane draws these as an empty state, not as a status line, and an empty
   * state leads with what is going on before it explains it. A title that
   * merely repeated the first clause of the sentence under it would be the
   * heading costing a line and saying nothing.
   */
  check("every unavailable state leads with a headline the sentence does not repeat", () => {
    const config = globalThis.__DEZZI_CONFIG__
    const states = []

    delete dom.window.__STORE
    states.push(inventory.readInventory())
    globalThis.__DEZZI_CONFIG__ = {}
    states.push(inventory.readInventory())
    globalThis.__DEZZI_CONFIG__ = config
    dom.window.__STORE = stubStore({}, [])
    states.push(inventory.readInventory())

    for (const state of states) {
      assert.equal(state.available, false)
      assert.ok(state.title, "an unavailable state with no headline")
      assert.ok(state.title.length < 48, `the headline is a sentence: ${state.title}`)
      assert.doesNotMatch(state.title, /\.$/, `the headline is punctuated as prose: ${state.title}`)
      assert.notEqual(state.title, state.reason.split(".")[0])
    }
    assert.equal(new Set(states.map((state) => state.title)).size, states.length)
  })

  check("an object that is not a leva store is refused", () => {
    dom.window.__STORE = { getData: 1 }
    assert.equal(inventory.readInventory().available, false)
  })

  check("a store with no registered controls reports why, not zero rows", () => {
    dom.window.__STORE = stubStore({}, [])
    const result = inventory.readInventory()
    assert.equal(result.available, false)
    assert.match(result.reason, /screen that sets your design options/)
    // And it no longer tells the reader to reopen the pane afterwards. The pane
    // subscribes to the host's store and repaints itself, so that instruction
    // described a step the product has never required.
    assert.doesNotMatch(result.reason, /reopen/i)
  })

  check("a stubbed store is projected into sections, folders and controls", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const result = inventory.readInventory()
    assert.equal(result.available, true)
    assert.deepEqual(
      result.sections.map((section) => section.name),
      ["Overview", "Sidebar"]
    )
    const overview = result.sections[0]
    assert.deepEqual(
      overview.folders.map((folder) => folder.name),
      ["Hover", "Analytics"]
    )
    // 2 in Hover + 1 in Analytics/chart types; the save button is not a control.
    assert.equal(overview.controlCount, 3)
    assert.equal(result.controlCount, 4)
  })

  check("a save-as-default button becomes a folder badge, not a row", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const hover = inventory.readInventory().sections[0].folders[0]
    assert.equal(hover.hasSaveDefault, true)
    assert.deepEqual(
      hover.controls.map((control) => control.key),
      ["hoverPreset", "hoverScale"]
    )
  })

  check("named variants come through as the list a designer built", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const result = inventory.readInventory()
    const preset = result.sections[0].folders[0].controls[0]
    assert.deepEqual(preset.variants, ["None", "Lift", "Tilt 3D"])
    assert.equal(preset.value, "Lift")
    assert.equal(result.selectCount, 1)
    assert.equal(result.variantCount, 3)
  })

  check("explicit bindings annotate relevance and the source-default address", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const control = inventory.readInventory().sections[0].folders[0].controls[0]
    assert.equal(control.relationship, "spacing within")
    assert.deepEqual(control.selectors, ["[data-card]"])
    assert.equal(control.defaultGroup, "Card hover")
    assert.equal(control.defaultKey, "hoverPreset")
    assert.equal(control.canPersistDefault, true)
  })

  check("unbound paths stay unbound instead of guessing from their names", () => {
    const tree = inventory.buildTree(SAMPLE, SAMPLE_VISIBLE, [])
    const control = tree.sections[0].folders[0].controls[0]
    assert.equal(control.relationship, null)
    assert.deepEqual(control.selectors, [])
    assert.equal(control.defaultGroup, null)
  })

  check("highlight dispatch carries only host-declared target elements", () => {
    const card = dom.window.document.createElement("article")
    card.setAttribute("data-card", "")
    dom.window.document.body.append(card)
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const control = inventory.readInventory().sections[0].folders[0].controls[0]
    let detail = null
    dom.window.addEventListener("dezzi:highlight-elements", (event) => {
      detail = event.detail
    }, { once: true })
    const resolved = inventory.highlightControlTargets(control)
    assert.deepEqual(resolved.elements, [card])
    assert.deepEqual(detail.elements, [card])
    assert.equal(detail.relationship, "spacing within")
  })

  check("a control hidden by a render predicate is listed, flagged hidden", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const nested = inventory.readInventory().sections[0].folders[1].folders[0].controls[0]
    assert.equal(nested.key, "barWidth")
    assert.equal(nested.visible, false)
  })

  // Agents publish options with raw keys once design-options.md teaches them how.
  check("a key with no label reads as words; the filter still finds the raw key", () => {
    const tree = inventory.buildTree(
      {
        "Card.hoverPreset": { type: "STRING", value: "Lift" },
        "Card.cardCSSRadius": { type: "NUMBER", value: 12 },
        "Card.glow_blur": { type: "NUMBER", value: 4 },
        "Card.labelled": { type: "BOOLEAN", label: "Has a label", value: true },
      },
      ["Card.hoverPreset", "Card.cardCSSRadius", "Card.glow_blur", "Card.labelled"],
      []
    )
    const controls = tree.sections[0].controls
    assert.deepEqual(controls.map((control) => control.label), ["Hover preset", "Card CSS radius", "Glow blur", "Has a label"])
    assert.deepEqual(controls.map((control) => control.key), ["hoverPreset", "cardCSSRadius", "glow_blur", "labelled"])
    const found = inventory.filterTree(tree.sections, "hoverPreset")
    assert.deepEqual(found[0].controls.map((control) => control.key), ["hoverPreset"])
  })

  check("with nothing set up, the empty tab says to ask your agent", () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    try {
      assert.match(inventory.readInventory().reason, /ask your agent to add them/)
    } finally {
      globalThis.__DEZZI_CONFIG__ = config
    }
  })

  check("bounds published beside the value count as bounds too", () => {
    const tree = inventory.buildTree(
      { "Page.radius": { type: "NUMBER", label: "Corner radius", value: 12, min: 0, max: 32, step: 2 } },
      ["Page.radius"],
      []
    )
    assert.deepEqual(tree.sections[0].controls[0].bounds, { min: 0, max: 32, step: 2 })
  })

  check("number bounds survive so the editor can clamp", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const scale = inventory.readInventory().sections[0].folders[0].controls[1]
    assert.deepEqual(scale.bounds, { min: 1, max: 1.2, step: 0.01 })
  })

  check("setControlValue writes through, and a rejection is a false not a throw", () => {
    const store = stubStore(SAMPLE, SAMPLE_VISIBLE)
    dom.window.__STORE = store
    assert.equal(inventory.setControlValue("Overview.Hover.hoverPreset", "Tilt 3D"), true)
    assert.deepEqual(store.writes, [["Overview.Hover.hoverPreset", "Tilt 3D"]])
    // The rejection path warns on purpose; the stack would drown the results.
    const warn = console.warn
    console.warn = () => {}
    try {
      assert.equal(inventory.setControlValue("Broken.control", "x"), false)
    } finally {
      console.warn = warn
    }
  })

  check("subscribeToLeva degrades to a no-op when the store has no useStore", () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    const unsubscribe = inventory.subscribeToLeva(() => {})
    assert.equal(typeof unsubscribe, "function")
    unsubscribe()
  })

  /*
   * Prototype toggles usually live in the app's own state, not in Leva. A host
   * with no config at all can still hand them over on the conventional global.
   */
  check("with no config, a store on window.__DEZZI_CONTROLS__ is listed", () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    try {
      dom.window.__DEZZI_CONTROLS__ = stubStore(
        { "Card layout options.full-height": { type: "BOOLEAN", label: "Full-height canvas", value: false } },
        ["Card layout options.full-height"]
      )
      const result = inventory.readInventory()
      assert.equal(result.available, true)
      assert.deepEqual(result.sections.map((section) => section.name), ["Card layout options"])
      const control = result.sections[0].controls[0]
      assert.equal(control.label, "Full-height canvas")
      assert.equal(control.canPersistDefault, false)
      assert.equal(inventory.setControlValue("Card layout options.full-height", true), true)
    } finally {
      delete dom.window.__DEZZI_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
    }
  })

  check("every published store is listed, the configured one first", () => {
    const other = stubStore({ "Other.flag": { type: "BOOLEAN", label: "flag", value: true } }, ["Other.flag"])
    dom.window.__DEZZI_CONTROLS__ = other
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    try {
      assert.deepEqual(
        inventory.readInventory().sections.map((section) => section.name),
        ["Overview", "Sidebar", "Other"]
      )
      // And a write goes to the store that owns the path, not to the first one.
      assert.equal(inventory.setControlValue("Other.flag", false), true)
      assert.deepEqual(other.writes, [["Other.flag", false]])
    } finally {
      delete dom.window.__DEZZI_CONTROLS__
    }
  })

  check("the conventional global can hold a list of stores", () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    const page = stubStore({ "This page.full": { type: "BOOLEAN", label: "Full-height canvas", value: false } }, [])
    const app = stubStore(
      { "Theme.mode": { type: "SELECT", label: "Theme", value: "dark", settings: { keys: ["Light", "Dark"], values: ["light", "dark"] } } },
      []
    )
    // Published app-wide store FIRST: it still lists after the page's own.
    app.scope = "app"
    dom.window.__DEZZI_CONTROLS__ = [app, page, { not: "a store" }]
    try {
      const result = inventory.readInventory()
      assert.deepEqual(result.sections.map((section) => section.name), ["This page", "Theme"])
      assert.equal(inventory.setControlValue("Theme.mode", "light"), true)
      assert.deepEqual(app.writes, [["Theme.mode", "light"]])
    } finally {
      delete dom.window.__DEZZI_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
    }
  })

  await checkAsync("a store that appears after subscribing is picked up and subscribed to", async () => {
    delete dom.window.__STORE
    let calls = 0
    const unsubscribe = inventory.subscribeToLeva(() => {
      calls += 1
    })
    try {
      const listeners = new Set()
      dom.window.__STORE = {
        ...stubStore(SAMPLE, SAMPLE_VISIBLE),
        useStore: {
          subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
        },
      }
      await new Promise((resolve) => setTimeout(resolve, 1100))
      assert.equal(calls, 1, "the store's arrival did not notify")
      assert.equal(listeners.size, 1, "the late store was never subscribed to")
      for (const listener of listeners) listener()
      assert.equal(calls, 2)
      unsubscribe()
      assert.equal(listeners.size, 0, "unsubscribing left the store listener attached")
    } finally {
      unsubscribe()
      dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    }
  })

  /*
   * Options nobody published: the on/off descriptors an app hands to its own
   * menus, found in the live React tree. Built here as a hand-made fiber tree
   * on a container, which is all `discover.ts` reads.
   */
  const discovery = await load("src/options/discover.ts")
  const fiber = (type, props = {}, children = []) => {
    const node = { type, memoizedProps: props, stateNode: null, child: null, sibling: null, return: null }
    children.forEach((child, index) => {
      child.return = node
      if (index === 0) node.child = child
      else children[index - 1].sibling = child
    })
    return node
  }
  const named = (name) => ({ [name]: function () {} })[name]
  const mount = (tree) => {
    const container = dom.window.document.createElement("div")
    const root = fiber(null, {}, [tree])
    root.stateNode = { current: root }
    container["__reactContainer$test"] = root
    dom.window.document.body.append(container)
    return container
  }
  const writes = []
  const moreItems = [
    { id: "raw", label: "View raw config", onSelect: () => {} },
    { type: "toggle", id: "full", label: "Full-height canvas", checked: false, onCheckedChange: (v) => writes.push(["full", v]) },
    { type: "divider", id: "d1" },
    { type: "toggle", id: "mesh", label: "Show mesh gradient", checked: true, onCheckedChange: (v) => writes.push(["mesh", v]) },
  ]
  const checkoutFlow = () =>
    fiber(named("CheckoutFlowView"), {}, [
      fiber(named("ProjectPageHeader"), { moreItems }, [fiber(named("ProjectMoreMenu"), { items: moreItems }, [fiber("div", {})])]),
      fiber(named("NavMenu"), { menu: { label: "Card layout options", options: [{ id: "x", label: "Hide card icons", checked: false, onCheckedChange: () => {} }] } }),
      // A form row is not an option: its value is not on/off.
      fiber(named("SettingsRows"), { rows: [{ label: "Model", value: "standard", options: ["standard"], onChange: () => {} }] }),
    ])

  check("discovery finds on/off items in a page's menus, filed under the page", () => {
    const container = mount(checkoutFlow())
    try {
      const found = discovery.scanOptions(dom.window.document)
      assert.deepEqual(
        found.map((option) => [option.section, option.label, option.checked]),
        [
          ["Checkout flow", "Full-height canvas", false],
          ["Checkout flow", "Show mesh gradient", true],
          ["Card layout options", "Hide card icons", false],
        ],
        "the same list handed down twice was listed twice, or an action or a form row slipped in"
      )
      found[0].set(true)
      assert.deepEqual(writes.at(-1), ["full", true])
    } finally {
      container.remove()
    }
  })

  check("discovery names a section the way a designer reads it", () => {
    assert.equal(discovery.humanize("CheckoutFlowView"), "Checkout flow")
    assert.equal(discovery.humanize("BillingHistoryPage"), "Billing history")
    assert.equal(discovery.humanize("ExportPDFView"), "Export PDF")
    assert.equal(discovery.humanize("e"), null, "a minified name became a section")
  })

  check("discovery never reads the editor's own chrome", () => {
    const container = mount(checkoutFlow())
    container.setAttribute("data-dezzi", "")
    try {
      assert.deepEqual(discovery.scanOptions(dom.window.document), [])
    } finally {
      container.remove()
    }
  })

  await checkAsync("discovered options join the inventory, and a published twin wins", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    const published = stubStore(
      { "Page.full": { type: "BOOLEAN", label: "Full-height canvas", value: true } },
      ["Page.full"]
    )
    dom.window.__DEZZI_CONTROLS__ = published
    const container = mount(checkoutFlow())
    // A scan is reused for a quarter second; start from a fresh one.
    await new Promise((resolve) => setTimeout(resolve, 300))
    try {
      const result = inventory.readInventory()
      assert.equal(result.available, true)
      const rows = result.sections.flatMap((section) => section.controls.map((control) => [section.name, control.label]))
      assert.deepEqual(rows, [
        ["Page", "Full-height canvas"],
        ["Checkout flow", "Show mesh gradient"],
        ["Card layout options", "Hide card icons"],
      ])
      const mesh = result.sections[1].controls[0]
      assert.equal(inventory.setControlValue(mesh.path, false), true)
      assert.deepEqual(writes.at(-1), ["mesh", false])
    } finally {
      container.remove()
      delete dom.window.__DEZZI_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })

  /*
   * The list follows the page. A router's `pushState` fires no event, so the
   * route is watched; coming back to the window repaints at once.
   */
  await checkAsync("a page change repaints the list without waiting for a store to say so", async () => {
    dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    let calls = 0
    const unsubscribe = inventory.subscribeToLeva(() => {
      calls += 1
    })
    try {
      // A hash route, as the host uses; pushState fires no hashchange, so this is the polled path.
      dom.window.history.pushState({}, "", "#/dashboard/settings/checkout")
      await new Promise((resolve) => setTimeout(resolve, 400))
      assert.ok(calls >= 1, "a pushState navigation went unnoticed")
      const before = calls
      dom.window.dispatchEvent(new dom.window.Event("focus"))
      assert.equal(calls, before + 1, "coming back to the window did not repaint")
    } finally {
      unsubscribe()
    }
    const settled = calls
    dom.window.history.pushState({}, "", "#/somewhere-else")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(calls, settled, "an unsubscribed listener still followed the page")
  })

  check("filtering matches a variant name, not just the control name", () => {
    const tree = inventory.buildTree(SAMPLE, SAMPLE_VISIBLE)
    const hit = inventory.filterTree(tree.sections, "tilt 3d")
    assert.deepEqual(
      hit.map((section) => section.name),
      ["Overview"]
    )
    assert.deepEqual(
      hit[0].folders[0].controls.map((control) => control.key),
      ["hoverPreset"]
    )
  })

  check("filtering a folder name keeps everything inside it", () => {
    const tree = inventory.buildTree(SAMPLE, SAMPLE_VISIBLE)
    const hit = inventory.filterTree(tree.sections, "sidebar")
    assert.equal(hit.length, 1)
    assert.equal(hit[0].controlCount, 1)
  })

  /*
   * Legacy rename guard: hosts written before the Dezzi rename still publish
   * stores on `window.__DESIGNLAYER_CONTROLS__`. Keep listing, writing and
   * subscribing to them alongside `window.__DEZZI_CONTROLS__`.
   */
  check("with no config, legacy window.__DESIGNLAYER_CONTROLS__ stores are still listed and written", () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    const page = stubStore(
      {
        "App builder options.scenario": {
          type: "SELECT",
          label: "CUJs",
          value: "freestyle",
          settings: { keys: ["Build mode", "Plan mode"], values: ["freestyle", "plan-first"] },
        },
        "App builder options.previewTop": {
          type: "NUMBER",
          label: "Preview top",
          value: 160,
          min: 40,
          max: 360,
          step: 4,
        },
      },
      ["App builder options.scenario", "App builder options.previewTop"]
    )
    const app = stubStore(
      {
        "Whole app.theme": {
          type: "SELECT",
          label: "Theme",
          value: "system",
          settings: { keys: ["System", "Light", "Dark"], values: ["system", "light", "dark"] },
        },
      },
      ["Whole app.theme"]
    )
    app.scope = "app"
    dom.window.__DESIGNLAYER_CONTROLS__ = [app, page]
    try {
      const result = inventory.readInventory()
      assert.equal(result.available, true, "legacy __DESIGNLAYER_CONTROLS__ stores were ignored")
      assert.deepEqual(
        result.sections.map((section) => section.name),
        ["App builder options", "Whole app"]
      )
      assert.equal(result.controlCount, 3)
      assert.equal(inventory.setControlValue("App builder options.scenario", "plan-first"), true)
      assert.deepEqual(page.writes, [["App builder options.scenario", "plan-first"]])
      assert.equal(inventory.setControlValue("Whole app.theme", "dark"), true)
      assert.deepEqual(app.writes, [["Whole app.theme", "dark"]])
    } finally {
      delete dom.window.__DESIGNLAYER_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
    }
  })

  check("when both __DEZZI_CONTROLS__ and legacy __DESIGNLAYER_CONTROLS__ exist, both list and Dezzi wins on collision", () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    const newer = stubStore(
      { "Shared.mode": { type: "BOOLEAN", label: "New mode", value: true } },
      ["Shared.mode"]
    )
    const legacy = stubStore(
      {
        "Shared.mode": { type: "BOOLEAN", label: "Old mode", value: false },
        "Legacy only.flag": { type: "BOOLEAN", label: "Legacy flag", value: true },
      },
      ["Shared.mode", "Legacy only.flag"]
    )
    dom.window.__DEZZI_CONTROLS__ = [newer]
    dom.window.__DESIGNLAYER_CONTROLS__ = [newer, legacy]
    try {
      const result = inventory.readInventory()
      assert.equal(result.available, true)
      assert.deepEqual(
        result.sections.map((section) => section.name),
        ["Shared", "Legacy only"]
      )
      assert.equal(result.sections[0].controls[0].label, "New mode")
      assert.equal(inventory.setControlValue("Legacy only.flag", false), true)
      assert.deepEqual(legacy.writes, [["Legacy only.flag", false]])
    } finally {
      delete dom.window.__DEZZI_CONTROLS__
      delete dom.window.__DESIGNLAYER_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
    }
  })

  await checkAsync("a legacy __DESIGNLAYER_CONTROLS__ store arriving late and an unsubscribed store mutating both notify", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete dom.window.__STORE
    let calls = 0
    const unsubscribe = inventory.subscribeToLeva(() => {
      calls += 1
    })
    try {
      const state = { "Page.flag": { type: "BOOLEAN", label: "Flag", value: false } }
      dom.window.__DESIGNLAYER_CONTROLS__ = {
        getData: () => ({ ...state }),
        getVisiblePaths: () => Object.keys(state),
        setValueAtPath: (p, v) => {
          state[p] = { ...state[p], value: v }
        },
      }
      await new Promise((resolve) => setTimeout(resolve, 1150))
      assert.ok(calls >= 1, "late legacy __DESIGNLAYER_CONTROLS__ store did not notify")
      const afterAttach = calls
      // Same store object mutates without useStore.subscribe (e.g. lazy page mount).
      state["Page.extra"] = { type: "BOOLEAN", label: "Extra", value: true }
      await new Promise((resolve) => setTimeout(resolve, 1150))
      assert.ok(calls > afterAttach, "in-place mutation on an unsubscribed store did not notify")
    } finally {
      unsubscribe()
      delete dom.window.__DESIGNLAYER_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
      dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    }
  })

  /*
   * Non-React / pure HTML prototype discovery: floating prototype panels
   * (collapsed or open), tweak forms, and standalone appearance/theme switches.
   */
  await checkAsync("DOM discovery captures an HTML prototype control panel with folders, choices, sliders, colors, switches and inert state", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete dom.window.__STORE
    const panel = dom.window.document.createElement("aside")
    panel.className = "leva"
    panel.setAttribute("data-leva", "")
    panel.setAttribute("data-ctrl-panel", "")
    panel.setAttribute("data-collapsed", "1")
    panel.setAttribute("aria-label", "Prototype controls")
    panel.innerHTML = `
      <section class="leva-folder" data-folder="design">
        <button type="button" data-folder-btn="design"><span>Design</span></button>
        <div class="leva-row">
          <span class="leva-lbl" id="lbl-theme">Theme</span>
          <div role="group" aria-labelledby="lbl-theme">
            <button type="button" data-value="light" aria-pressed="true">Light</button>
            <button type="button" data-value="dark" aria-pressed="false">Dark</button>
          </div>
        </div>
        <div class="leva-row">
          <span class="leva-lbl" id="lbl-hero">Hero</span>
          <div role="group" aria-labelledby="lbl-hero">
            <button type="button" aria-pressed="true">Classic</button>
            <button type="button" aria-pressed="false">Grid</button>
            <button type="button" aria-pressed="false">Prism</button>
          </div>
        </div>
      </section>
      <section class="leva-folder" data-folder="sections">
        <button type="button" data-folder-btn="sections"><span>Sections</span></button>
        <div class="leva-row">
          <label class="leva-lbl" for="lv-pad">Padding</label>
          <div class="leva-ctrl">
            <input id="lv-pad" type="range" min="24" max="240" step="1" value="160">
            <input type="number" min="24" max="240" step="1" value="160" aria-label="Section padding pixels">
          </div>
        </div>
        <div class="leva-row" inert>
          <label class="leva-lbl" for="lv-altbg">Alt bg</label>
          <div class="leva-ctrl">
            <input id="lv-altbg" type="color" value="#f5f5f5">
            <input type="text" maxlength="7" value="#f5f5f5" aria-label="Alt bg hex">
          </div>
        </div>
      </section>
      <section class="leva-folder" data-folder="misc">
        <button type="button" data-folder-btn="misc"><span>Misc</span></button>
        <div class="leva-row">
          <label for="lv-grid">Show grid</label>
          <input id="lv-grid" type="checkbox" checked>
        </div>
        <div class="leva-row">
          <label for="lv-density">Density</label>
          <select id="lv-density">
            <option value="compact">Compact</option>
            <option value="comfortable" selected>Comfortable</option>
          </select>
        </div>
      </section>
      <div class="leva-foot">
        <button type="button">Save</button>
        <button type="button">Reset</button>
      </div>
    `
    // Wire real DOM handlers to prove Dezzi's writes drive the HTML app live.
    const events = []
    panel.querySelectorAll('[role="group"] button').forEach((btn) => {
      btn.addEventListener("click", () => {
        btn.parentElement.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)))
        events.push(["group", btn.textContent.trim()])
      })
    })
    const padRange = panel.querySelector("#lv-pad")
    padRange.addEventListener("input", () => events.push(["pad", Number(padRange.value)]))
    const colorInput = panel.querySelector("#lv-altbg")
    colorInput.addEventListener("input", () => events.push(["color", colorInput.value]))
    const gridCheck = panel.querySelector("#lv-grid")
    gridCheck.addEventListener("change", () => events.push(["grid", gridCheck.checked]))
    const densitySelect = panel.querySelector("#lv-density")
    densitySelect.addEventListener("change", () => events.push(["density", densitySelect.value]))

    dom.window.document.body.append(panel)
    await new Promise((resolve) => setTimeout(resolve, 300))
    try {
      const result = inventory.readInventory()
      assert.equal(result.available, true, "HTML prototype panel was not discovered")
      assert.deepEqual(
        result.sections.map((section) => section.name),
        ["Design", "Sections", "Misc"]
      )
      // Companion number & hex text inputs and footer Save/Reset buttons must NOT appear as extra rows.
      const byPath = Object.fromEntries(
        result.sections.flatMap((section) => section.controls.map((control) => [control.path, control]))
      )
      assert.deepEqual(
        Object.keys(byPath),
        ["Design.Theme", "Design.Hero", "Sections.Padding", "Sections.Alt bg", "Misc.Show grid", "Misc.Density"]
      )
      assert.deepEqual(byPath["Design.Theme"].variants, ["Light", "Dark"])
      assert.equal(byPath["Design.Theme"].value, "Light")
      assert.deepEqual(byPath["Sections.Padding"].bounds, { min: 24, max: 240, step: 1 })
      assert.equal(byPath["Sections.Padding"].value, 160)
      assert.equal(byPath["Sections.Alt bg"].type, "COLOR")
      assert.equal(byPath["Sections.Alt bg"].value, "#f5f5f5")
      assert.equal(byPath["Sections.Alt bg"].disabled, true, "inert row should be marked disabled")
      assert.equal(byPath["Misc.Show grid"].type, "BOOLEAN")
      assert.equal(byPath["Misc.Show grid"].value, true)
      assert.deepEqual(byPath["Misc.Density"].variants, ["Compact", "Comfortable"])
      assert.equal(byPath["Misc.Density"].value, "comfortable")

      // Writes drive the real HTML DOM controls.
      assert.equal(inventory.setControlValue("Design.Theme", "Dark"), true)
      assert.equal(inventory.setControlValue("Sections.Padding", 96), true)
      assert.equal(inventory.setControlValue("Sections.Alt bg", "1a2b3c"), true)
      assert.equal(inventory.setControlValue("Misc.Show grid", false), true)
      assert.equal(inventory.setControlValue("Misc.Density", "compact"), true)
      assert.deepEqual(events, [
        ["group", "Dark"],
        ["pad", 96],
        ["color", "#1a2b3c"],
        ["grid", false],
        ["density", "compact"],
      ])
    } finally {
      panel.remove()
      globalThis.__DEZZI_CONFIG__ = config
      dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })

  await checkAsync("DOM discovery captures data-tweak forms (ranges + radiogroup) and standalone appearance controls without false positives", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete dom.window.__STORE
    const host = dom.window.document.createElement("div")
    host.innerHTML = `
      <form class="tweak" data-tweak aria-labelledby="tweak-title">
        <p id="tweak-title">Try it on this page</p>
        <label><span class="tweak-label">Size <output aria-hidden="true">880</output></span>
          <input type="range" name="size" aria-label="Size" min="480" max="960" step="10" value="880">
        </label>
        <div>
          <span id="mood-lbl">Mood</span>
          <div role="radiogroup" aria-labelledby="mood-lbl">
            <label><input type="radio" name="mood" value="idle" aria-label="Idle" checked></label>
            <label><input type="radio" name="mood" value="happy" aria-label="Happy"></label>
          </div>
        </div>
      </form>
      <div role="group" aria-label="Preview appearance">
        <button type="button" aria-pressed="true">App</button>
        <button type="button" aria-pressed="false">Light</button>
        <button type="button" aria-pressed="false">Dark</button>
      </div>
      <button type="button" data-theme-toggle aria-label="Switch to dark theme"></button>
      <!-- Noise that MUST be ignored -->
      <div role="search"><input type="search" aria-label="Search"><select data-library-filter><option value="">All</option><option value="ui">UI</option></select></div>
      <div role="tablist" aria-label="Languages"><button role="tab" aria-selected="true">Python</button><button role="tab" aria-selected="false">Go</button></div>
      <main><input type="checkbox" aria-label="Document task item"><button type="button">Submit form</button></main>
      <aside data-dezzi aria-label="Prototype controls"><input type="checkbox" aria-label="Dezzi internal"></aside>
    `
    dom.window.document.body.append(host)
    await new Promise((resolve) => setTimeout(resolve, 300))
    try {
      const result = inventory.readInventory()
      assert.equal(result.available, true)
      const pairs = result.sections.flatMap((section) => section.controls.map((control) => [section.name, control.label, control.type]))
      assert.deepEqual(pairs, [
        ["Try it on this page", "Size", "NUMBER"],
        ["Try it on this page", "Mood", "SELECT"],
        ["Page options", "Preview appearance", "SELECT"],
      ])
      // Writing Mood radio checks the radio and dispatches change.
      let picked = null
      host.querySelector('input[value="happy"]').addEventListener("change", () => { picked = "happy" })
      assert.equal(inventory.setControlValue("Try it on this page.Mood", "happy"), true)
      assert.equal(picked, "happy")
      assert.equal(host.querySelector('input[value="happy"]').checked, true)
    } finally {
      host.remove()
      globalThis.__DEZZI_CONFIG__ = config
      dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })

  await checkAsync("DOM-discovered option writes bypass Inspect/Notes click blocking via withHostAction", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete dom.window.__STORE
    // Bundle inventory + focus in one module graph so they share `hostActionDepth` the way dist/dezzi.js does.
    const { build } = await import("esbuild")
    const combined = await build({
      stdin: {
        contents: `
          export * as inv from "./src/options/inventory.ts"
          export * as focus from "./src/core/focus.ts"
        `,
        resolveDir: PACKAGE_DIR,
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      write: false,
      logLevel: "silent",
    })
    const { inv, focus } = await import(
      `data:text/javascript;base64,${Buffer.from(combined.outputFiles[0].text).toString("base64")}`
    )

    const group = dom.window.document.createElement("div")
    group.setAttribute("role", "group")
    group.setAttribute("aria-label", "Preview appearance")
    group.innerHTML = `
      <button type="button" aria-pressed="true">Light</button>
      <button type="button" aria-pressed="false">Dark</button>
    `
    let hostClicks = 0
    const darkBtn = group.querySelectorAll("button")[1]
    darkBtn.addEventListener("click", () => {
      hostClicks += 1
      darkBtn.setAttribute("aria-pressed", "true")
    })
    // Simulate canvas/notes capture-phase click interceptor gated on the real shared `focus.isHostAction()`.
    const blocker = (event) => {
      if (focus.isHostAction()) return
      event.preventDefault()
      event.stopPropagation()
    }
    dom.window.addEventListener("click", blocker, true)
    dom.window.document.body.append(group)
    try {
      // Raw host click is blocked while Inspect/Notes intercepts canvas clicks.
      darkBtn.click()
      assert.equal(hostClicks, 0, "baseline capture blocker must stop unguarded host clicks")
      // Writing through Design options passes straight through withHostAction.
      assert.equal(inv.readInventory().available, true)
      assert.equal(inv.setControlValue("Page options.Preview appearance", "Dark"), true)
      assert.equal(hostClicks, 1, "Design options click was swallowed by Inspect/Notes click blocker")
      assert.equal(darkBtn.getAttribute("aria-pressed"), "true")
      // Confirm every production click blocker honors isHostAction().
      for (const rel of ["src/core/focus.ts", "src/shell/shell.ts", "src/canvas/index.ts", "src/annotations/canvas.ts"]) {
        const text = await fs.readFile(path.join(PACKAGE_DIR, rel), "utf8")
        assert.match(text, /isHostAction\(\)/, `${rel} must honor isHostAction() for Design options clicks`)
      }
      // Static rename guard: inventory.ts must keep reading both Dezzi and legacy DesignLayer globals.
      const invSrc = await fs.readFile(path.join(PACKAGE_DIR, "src/options/inventory.ts"), "utf8")
      assert.match(invSrc, /const DEFAULT_CONTROLS_GLOBAL = "__DEZZI_CONTROLS__"/)
      assert.match(invSrc, /const LEGACY_CONTROLS_GLOBAL = "__DESIGNLAYER_CONTROLS__"/)
      assert.match(invSrc, /addAll\(win\[LEGACY_CONTROLS_GLOBAL\]\)/)
    } finally {
      dom.window.removeEventListener("click", blocker, true)
      group.remove()
      globalThis.__DEZZI_CONFIG__ = config
      dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
    }
  })

  await checkAsync("HMR replacement on legacy __DESIGNLAYER_CONTROLS__ routes writes to the new store and late-mounting DOM panels notify", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete dom.window.__STORE
    const oldStore = stubStore({ "Page.flag": { type: "BOOLEAN", label: "Flag", value: false } }, ["Page.flag"])
    const newStore = stubStore({ "Page.flag": { type: "BOOLEAN", label: "Flag", value: true } }, ["Page.flag"])
    dom.window.__DESIGNLAYER_CONTROLS__ = [oldStore]
    let calls = 0
    const unsubscribe = inventory.subscribeToLeva(() => {
      calls += 1
    })
    let latePanel = null
    try {
      assert.equal(inventory.readInventory().available, true)
      // Simulate HMR swapping the store in place on the legacy global.
      dom.window.__DESIGNLAYER_CONTROLS__ = [newStore]
      assert.equal(inventory.setControlValue("Page.flag", false), true)
      assert.deepEqual(oldStore.writes, [], "write went to stale pre-HMR store")
      assert.deepEqual(newStore.writes, [["Page.flag", false]], "write missed post-HMR store")

      // Clear published store, mount an HTML prototype panel late (like deferred boot-rest.js), and confirm notification.
      delete dom.window.__DESIGNLAYER_CONTROLS__
      await new Promise((resolve) => setTimeout(resolve, 1150))
      const beforeLate = calls
      latePanel = dom.window.document.createElement("aside")
      latePanel.setAttribute("data-leva", "")
      latePanel.setAttribute("data-ctrl-panel", "")
      latePanel.innerHTML = `
        <section data-folder="design">
          <button data-folder-btn="design"><span>Design</span></button>
          <div role="group" aria-label="Theme">
            <button type="button" aria-pressed="true">Light</button>
            <button type="button" aria-pressed="false">Dark</button>
          </div>
        </section>
        <div class="leva-foot">
          <button type="button" data-leva-save>Save</button>
          <button type="button" data-leva-reset disabled>Reset</button>
        </div>
      `
      dom.window.document.body.append(latePanel)
      await new Promise((resolve) => setTimeout(resolve, 1150))
      assert.ok(calls > beforeLate, "late-mounting HTML prototype panel did not notify subscribeToLeva")
      const after = inventory.readInventory()
      assert.equal(after.available, true)
      assert.deepEqual(after.actions.map((a) => a.kind), ["save", "reset"])
    } finally {
      unsubscribe()
      latePanel?.remove()
      delete dom.window.__DESIGNLAYER_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
      dom.window.__STORE = stubStore(SAMPLE, SAMPLE_VISIBLE)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })

  return inventory
}

function prototypeCases(inventory) {
  console.log("\nNull-prototype guard")

  check("the index every path is keyed on has no prototype", () => {
    assert.equal(Object.getPrototypeOf(inventory.nullIndex()), null)
  })

  check("a __proto__ path builds a folder instead of reassigning the prototype", () => {
    const data = {
      "__proto__.polluted.key": { type: "STRING", label: "key", value: "x" },
      "Real.Folder.key": { type: "STRING", label: "key", value: "y" },
    }
    const tree = inventory.buildTree(data, Object.keys(data))
    assert.equal({}.polluted, undefined, "Object.prototype was polluted")
    assert.equal(Object.prototype.polluted, undefined)
    assert.ok(
      tree.sections.some((section) => section.name === "__proto__"),
      "the __proto__ segment should be listed as an ordinary folder"
    )
    assert.equal(tree.controlCount, 2)
  })

  check("a __proto__ entry in visiblePaths is not read off Object.prototype", () => {
    const tree = inventory.buildTree({}, ["__proto__", "toString"])
    assert.equal(tree.controlCount, 0)
    assert.deepEqual(tree.sections, [])
  })

  check("zero-width padding does not create ten distinct labels", () => {
    assert.equal(inventory.plainLabel("save as default​​‍"), "save as default")
    assert.equal(inventory.plainLabel(undefined), "")
  })
}

async function sourceDefaultCases() {
  console.log("\nSource-backed control defaults")
  const { parseArgs } = await import(path.join(PACKAGE_DIR, "cli.mjs"))
  const { browserPrelude, resolveConfig } = await import(path.join(PACKAGE_DIR, "config.mjs"))
  const { createControlDefaults } = await import(
    path.join(PACKAGE_DIR, "server/control-defaults.mjs")
  )
  const { createDezziRoutes } = await import(
    path.join(PACKAGE_DIR, "server/routes.mjs")
  )
  const fixtureDir = path.join(PACKAGE_DIR, "test/.control-default-fixture")
  const fixture = path.join(fixtureDir, "defaults.ts")
  const source = `// unrelated header stays byte-for-byte\nexport const DEFAULTS: Record<string, Record<string, unknown>> = {\n  "Card": {\n    // keep this note\n    "gap": 8,\n    "color": "#fff",\n    "dynamic": makeDefault(),\n  },\n  "Other": { "flag": true },\n}\n\nexport const SENTINEL = "untouched"\n`

  await fs.mkdir(fixtureDir, { recursive: true })
  await fs.writeFile(fixture, source)
  const config = resolveConfig(
    {
      projectRoot: PACKAGE_DIR,
      source: { roots: [fixtureDir], extensions: [".ts"] },
      controls: {
        leva: {
          storeGlobal: "__STORE",
          sourceDefaults: { file: fixture, exportName: "DEFAULTS" },
          bindings: [],
        },
      },
    },
    { cwd: PACKAGE_DIR }
  )
  const defaults = createControlDefaults(config)

  check("generic defaults do not assume Leva, Agentation, or host chrome", () => {
    const generic = resolveConfig({}, { cwd: PACKAGE_DIR })
    assert.deepEqual(generic.chrome.trustedSelectors, [])
    assert.equal(generic.chrome.trustedSelector, "")
    assert.equal(generic.controls.leva, null)
  })

  check("CLI open flags preserve an explicit false override", () => {
    assert.equal(parseArgs([]).open, undefined)
    assert.equal(parseArgs(["--open"]).open, true)
    assert.equal(parseArgs(["--no-open"]).open, false)
  })

  check("a relative projectRoot resolves from the config file, not process cwd", () => {
    const configPath = path.join(PACKAGE_DIR, ".local", "configs", "dezzi.config.mjs")
    const resolved = resolveConfig(
      { projectRoot: "../.." },
      { configPath, cwd: path.join(PACKAGE_DIR, "unrelated-cwd") }
    )
    assert.equal(resolved.projectRoot, path.resolve(PACKAGE_DIR))
  })

  /*
   * A host writes `src/lib/…` in its config meaning its own src. Resolved
   * against `process.cwd()` that became a path inside whatever directory the
   * command was typed in — outside the project by definition, and refused as
   * such. The start screen made this the normal case: it can be answered from
   * any folder on the machine, so the whole options panel and the AI handoff
   * went dark on projects that had done nothing wrong.
   */
  check("a relative source-default file is the project's, not the caller's", () => {
    const relative = resolveConfig(
      {
        projectRoot: PACKAGE_DIR,
        source: { roots: ["test/.control-default-fixture"], extensions: [".ts"] },
        controls: {
          leva: {
            storeGlobal: "__STORE",
            sourceDefaults: { file: "test/.control-default-fixture/defaults.ts", exportName: "DEFAULTS" },
            bindings: [],
          },
        },
      },
      { cwd: PACKAGE_DIR }
    )
    const elsewhere = process.cwd()
    process.chdir(os.tmpdir())
    try {
      assert.equal(createControlDefaults(relative).configured, true)
    } finally {
      process.chdir(elsewhere)
    }
  })

  check("the browser prelude excludes source-default file and export details", () => {
    const prelude = browserPrelude(config)
    assert.match(prelude, /"storeGlobal":"__STORE"/)
    assert.match(prelude, /"sourceDefaults":true/)
    assert.doesNotMatch(prelude, /defaults\.ts/)
    assert.doesNotMatch(prelude, /DEFAULTS/)
  })

  await checkAsync("reads and replaces one literal without reformatting the file", async () => {
    assert.deepEqual(await defaults.read("Card", "gap"), {
      configured: true,
      exists: true,
      value: 8,
    })
    await defaults.write("Card", "gap", 12)
    assert.equal(await fs.readFile(fixture, "utf8"), source.replace('"gap": 8', '"gap": 12'))
  })

  await checkAsync("adds and removes one key while preserving unrelated comments/content", async () => {
    await defaults.write("Card", "radius", 20)
    let next = await fs.readFile(fixture, "utf8")
    assert.match(next, /"radius": 20/)
    assert.match(next, /\/\/ keep this note/)
    assert.match(next, /export const SENTINEL = "untouched"/)
    assert.deepEqual(await defaults.remove("Card", "color"), { configured: true, existed: true })
    next = await fs.readFile(fixture, "utf8")
    assert.doesNotMatch(next, /"color"/)
    assert.match(next, /"gap": 12/)
    assert.match(next, /"radius": 20/)
    assert.match(next, /"Other": \{ "flag": true \}/)
  })

  await checkAsync("refuses to read, update, or remove a dynamic expression", async () => {
    await assert.rejects(defaults.read("Card", "dynamic"), /dynamic/)
    await assert.rejects(defaults.write("Card", "dynamic", 1), /dynamic/)
    await assert.rejects(defaults.remove("Card", "dynamic"), /dynamic/)
  })

  await checkAsync("loopback routes expose GET, PUT, and DELETE against the configured literal", async () => {
    const routes = createDezziRoutes(config)
    const server = http.createServer((request, response) => {
      if (routes.handle(request, response)) return
      response.writeHead(404).end()
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    const base = `http://127.0.0.1:${address.port}${config.apiPrefix}/control-default`
    const url = `${base}?${new URLSearchParams({ group: "Other", key: "flag" })}`
    try {
      const initial = await (await fetch(url)).json()
      assert.deepEqual(initial, { configured: true, exists: true, value: true })
      const put = await fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: false }),
      })
      assert.equal(put.status, 200)
      assert.equal((await put.json()).value, false)
      assert.match(await fs.readFile(fixture, "utf8"), /"Other": \{ "flag": false \}/)
      const drop = await fetch(url, { method: "DELETE" })
      assert.deepEqual(await drop.json(), { configured: true, existed: true })
      assert.doesNotMatch(await fs.readFile(fixture, "utf8"), /"flag"/)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  check("refuses a configured defaults file outside editable source roots", () => {
    const unsafe = resolveConfig(
      {
        projectRoot: PACKAGE_DIR,
        source: { roots: [fixtureDir], extensions: [".ts"] },
        controls: {
          leva: {
            storeGlobal: "__STORE",
            sourceDefaults: { file: path.join(PACKAGE_DIR, "elsewhere.ts"), exportName: "DEFAULTS" },
            bindings: [],
          },
        },
      },
      { cwd: PACKAGE_DIR }
    )
    assert.throws(() => createControlDefaults(unsafe), /outside editable source roots/)
  })

  await checkAsync("refuses a source-root symlink that resolves outside the project", async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "dezzi-outside-"))
    const outsideFile = path.join(outsideDir, "defaults.ts")
    const linkedFile = path.join(fixtureDir, "linked-defaults.ts")
    try {
      await fs.writeFile(outsideFile, 'export const DEFAULTS = { "Card": { "gap": 8 } }\n')
      await fs.symlink(outsideFile, linkedFile)
      const unsafe = resolveConfig(
        {
          projectRoot: PACKAGE_DIR,
          source: { roots: [fixtureDir], extensions: [".ts"] },
          controls: {
            leva: {
              storeGlobal: "__STORE",
              sourceDefaults: { file: linkedFile, exportName: "DEFAULTS" },
              bindings: [],
            },
          },
        },
        { cwd: PACKAGE_DIR }
      )
      assert.throws(() => createControlDefaults(unsafe), /outside editable source roots/)
    } finally {
      await fs.rm(linkedFile, { force: true })
      await fs.rm(outsideDir, { recursive: true, force: true })
    }
  })

  await fs.rm(fixtureDir, { recursive: true, force: true })
}

async function writerCases() {
  console.log("\nClass snapshot writer")
  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export { createWriter } from "./src/core/writer"
        export { edits } from "./src/annotations/journal"
      `,
      resolveDir: PACKAGE_DIR,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  const { createWriter, edits } = await import(
    `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
  )
  const parent = document.createElement("div")
  parent.className = "parent-shell"
  const element = document.createElement("button")
  element.className = "rounded px-2 text-sm"
  parent.append(element)
  document.body.append(parent)

  const selection = {
    element,
    tagName: "button",
    componentName: "Button",
    key: "Button:1:button0",
    source: {
      filePath: "src/Button.tsx",
      lineNumber: 1,
      columnNumber: 1,
      componentName: "Button",
    },
  }
  const writer = createWriter()

  check("a class swap previews, and its note keeps the class list it started from", () => {
    writer.applyClasses(selection, { remove: ["px-2"], add: ["px-4"] }, "Swap padding")
    assert.equal(element.className, "rounded text-sm px-4")
    const [edit] = edits()
    assert.equal(edit.property, "class")
    assert.equal(edit.from, "rounded px-2 text-sm")
    assert.equal(edit.to, "rounded text-sm px-4")
  })

  check("a pure removal previews and joins the same note", () => {
    writer.applyClasses(selection, { remove: ["text-sm"], add: [] }, "Remove text size")
    assert.equal(element.classList.contains("text-sm"), false)
    assert.equal(edits().length, 1, "one element's class list is one note")
    assert.equal(edits()[0].from, "rounded px-2 text-sm")
    assert.equal(edits()[0].to, "rounded px-4")
  })

  parent.remove()
}

async function baselineCases() {
  console.log("\nBaseline persistence")

  const client = await load("src/options/store.ts")
  const { normalizeOptionSet } = await import(
    path.join(PACKAGE_DIR, "server/options-store.mjs")
  )

  const KEY = "ProjectShell:412:div0/div1/div2/div3/main0/button3"
  const baseline = {
    id: client.BASELINE_OPTION_ID,
    name: "Before options",
    className: "rounded-md p-2",
    style: { opacity: "1" },
    createdAt: 1,
  }
  const saved = {
    id: "abc",
    name: "Option 1",
    className: "rounded-xl p-4",
    style: { opacity: "0.9" },
    createdAt: 2,
  }
  const set = { key: KEY, label: "ProjectShell", activeOptionId: "abc", options: [baseline, saved] }

  check("the baseline survives the server normaliser's four-field rebuild", () => {
    const stored = normalizeOptionSet(JSON.parse(JSON.stringify(set)), KEY)
    const roundTripped = client.baselineOf(stored, KEY)
    assert.deepEqual(roundTripped, {
      className: "rounded-md p-2",
      style: { opacity: "1" },
      text: undefined,
    })
  })

  check("a top-level baseline field would NOT have survived — hence the option slot", () => {
    const stored = normalizeOptionSet({ ...set, options: [saved], baseline }, KEY)
    assert.equal(stored.baseline, undefined)
    assert.equal(client.baselineOf(stored, KEY), null)
  })

  check("the baseline is never shown as one of the saved options", () => {
    const stored = normalizeOptionSet(JSON.parse(JSON.stringify(set)), KEY)
    assert.deepEqual(
      client.visibleOptions(stored).map((option) => option.id),
      ["abc"]
    )
    assert.equal(client.visibleOptions(null).length, 0)
  })

  check("an active option a client sends is ignored, and stored as none", () => {
    // Nothing reads an active option any more; the key stays, as null, for an
    // older checkout reading the same file.
    const stored = normalizeOptionSet({ ...set, activeOptionId: "abc" }, KEY)
    assert.equal(stored.activeOptionId, null)
  })

  check("a set with only a baseline reads as having no options", () => {
    const stored = normalizeOptionSet({ ...set, options: [baseline] }, KEY)
    assert.equal(client.visibleOptions(stored).length, 0)
    assert.notEqual(client.baselineOf(stored, KEY), null)
  })
}

/**
 * Everything the options subsystem now draws, in the two places it draws it.
 *
 * One bundle for both surfaces and for `core/store`, so the state these cases
 * write is the state the panels read. Loading each entry point separately would
 * give every module its own copy of the store and the writes would land
 * nowhere — which is also why the Controls pane's scope chip has to be driven
 * through the same `setState` the right panel's button calls.
 */
async function surfaceCases() {
  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export { scopedStyles, styledSection } from "./src/options/panel"
        export { typographySection } from "./src/panels/inspector/section-typography"
        export { fillSection } from "./src/panels/inspector/section-fill"
        export { strokeSection } from "./src/panels/inspector/section-stroke"
        export { effectsSection } from "./src/panels/inspector/section-effects"
        export { appearanceSection } from "./src/panels/inspector/section-appearance"
        export { unifiedLayoutSection } from "./src/panels/inspector/section-unified-layout"
        export { controlsTab, controlRow } from "./src/panels/controls"
        export { getState, setState, subscribe, primarySelection } from "./src/core/store"
      `,
      resolveDir: PACKAGE_DIR,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  return import(
    `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
  )
}

/**
 * Saved styles inside the design sections, one scope per section.
 *
 * The standalone "Saved styles" section is gone: each of Typography, Fill,
 * Stroke, Effects, Appearance and Layout carries a header toggle that opens
 * its scope's styles at the top of its body.
 */
function savedStylesCases(surface) {
  console.log("\nSaved styles, in the design sections")

  delete globalThis.window.__STORE
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })
  const { window } = globalThis

  const element = globalThis.document.createElement("p")
  element.textContent = "Hello"
  globalThis.document.body.append(element)
  const KEY = "panel-cases:1"
  const writes = []
  const context = {
    editor: {
      apiBase: "http://127.0.0.1:0/api",
      toast() {},
      getState: surface.getState,
      setState: surface.setState,
    },
    // Records every writer call, whatever the verb is named.
    writer: new Proxy({}, { get: (_, verb) => (...args) => writes.push([verb, ...args]) }),
    selection: { key: KEY, element, componentName: "Card", tagName: "p", source: null },
    computed: window.getComputedStyle(element),
    invalidate() {},
  }
  const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  const styles = (scope) => surface.scopedStyles(context, scope)
  /** Leaves the scope's panel in the wanted state, whatever an earlier case did. */
  const opened = (scope, open = true) => {
    const control = styles(scope)
    if ((control.action.getAttribute("aria-expanded") === "true") !== open) click(control.action)
    return styles(scope)
  }
  const option = (id, name, scope, className = "") => ({
    id,
    name,
    className,
    style: {},
    createdAt: Number(id.replace(/\D/g, "")) || 1,
    scope,
  })
  const withStyles = (...options) =>
    surface.setState({ optionSets: options.length ? { [KEY]: { key: KEY, options } } : {} })

  check("the header toggle is named for its scope and starts shut on a fresh element", () => {
    withStyles()
    const { action, body } = opened("typography", false)
    assert.equal(action.getAttribute("aria-label"), "Text styles")
    assert.equal(action.getAttribute("aria-expanded"), "false")
    assert.equal(action.disabled, false)
    assert.equal(body.hidden, true, "a shut panel with nothing applied still takes space")
    assert.equal(styles("fill").action.getAttribute("aria-label"), "Color styles")
  })

  check("the toggle opens in place and stays open across a rebuild", () => {
    withStyles()
    const shut = opened("typography", false)
    click(shut.action)
    assert.equal(shut.action.getAttribute("aria-expanded"), "true")
    assert.equal(shut.body.hidden, false)
    assert.equal(shut.body.querySelector(".de-style-panel").hidden, false)
    assert.equal(styles("typography").action.getAttribute("aria-expanded"), "true", "a rebuild closed it")
    assert.equal(styles("fill").action.getAttribute("aria-expanded"), "false", "open state leaked across scopes")
  })

  check("an empty scope names the action that fills it", () => {
    withStyles()
    const { body } = opened("typography")
    const text = body.querySelector(".de-style-empty")?.textContent ?? ""
    assert.match(text, RECOVERY, `the empty state names no action: ${text}`)
    assert.match(text, /text styles/)
  })

  check("Revert stays reachable while unavailable, and does nothing when pressed", () => {
    withStyles()
    const buttons = Array.from(opened("typography").body.querySelectorAll(".de-opt-actions button"))
    assert.deepEqual(buttons.map((b) => b.textContent.trim()), ["Save as text style", "Revert"])
    const revert = buttons[1]
    assert.equal(revert.getAttribute("aria-disabled"), "true")
    assert.equal(revert.disabled, false, "natively disabled hides its reason")
    writes.length = 0
    click(revert)
    assert.deepEqual(writes, [])
    assert.deepEqual(surface.getState().optionSets, {})
  })

  check("Save stores a style scoped to the section and restyles nothing", () => {
    withStyles()
    writes.length = 0
    const save = opened("typography").body.querySelector(".de-opt-actions button")
    click(save)
    const saved = surface.getState().optionSets[KEY]?.options.filter((o) => o.id !== "__baseline__" && o.scope)
    assert.equal(saved?.length, 1, JSON.stringify(surface.getState().optionSets[KEY]))
    assert.equal(saved[0].scope, "typography")
    assert.deepEqual(writes, [])
  })

  check("a style the element matches is shown without opening anything", () => {
    withStyles(option("s1", "Body", "typography"))
    const { body } = opened("typography", false)
    assert.equal(body.hidden, false)
    const row = body.querySelector(".de-style-applied")
    assert.ok(row && !row.hidden, "the applied style is not visible while the panel is shut")
    assert.match(row.textContent, /Body/)
    assert.equal(body.querySelector(".de-style-panel").hidden, true)
  })

  check("the open list is a radiogroup that checks the matching style", () => {
    withStyles(option("s1", "Body", "typography"), option("s2", "Large", "typography", "text-lg"))
    const { body } = opened("typography")
    const group = body.querySelector('[role="radiogroup"]')
    assert.equal(group?.getAttribute("aria-label"), "Text styles")
    const radios = Array.from(group.querySelectorAll('[role="radio"]'))
    assert.deepEqual(radios.map((r) => r.getAttribute("aria-checked")), ["true", "false"])
    for (const radio of radios) assert.equal(radio.querySelector("button"), null, "a radio owns a control")
    assert.equal(body.querySelector(".de-style-applied").hidden, true, "the name is drawn twice")
  })

  check("Update is unavailable on the matching style and live on the others", () => {
    withStyles(option("s1", "Body", "typography"), option("s2", "Large", "typography", "text-lg"))
    const updates = Array.from(opened("typography").body.querySelectorAll('button[aria-label^="Update"]'))
    assert.deepEqual(updates.map((b) => b.getAttribute("aria-disabled")), ["true", "false"])
    assert.ok(updates.every((b) => !b.disabled))
  })

  check("every row verb has an accessible name", () => {
    withStyles(option("s1", "Body", "typography"))
    const { body, action } = opened("typography")
    for (const button of [action, ...body.querySelectorAll("button")]) {
      assert.ok(button.getAttribute("aria-label") || button.textContent.trim(), button.outerHTML)
    }
    assert.ok(body.querySelector('button[aria-label="Rename Body"]'))
    assert.ok(body.querySelector('button[aria-label="Delete Body"]'))
  })

  check("a style saved in another scope is not offered here", () => {
    withStyles(option("s1", "Brand", "fill"), option("s2", "Body", "typography"))
    const names = Array.from(opened("typography").body.querySelectorAll('[role="radio"] .de-option-name')).map((n) =>
      n.textContent.trim()
    )
    assert.deepEqual(names, ["Body"])
  })

  check("choosing a style applies it through the writer", () => {
    withStyles(option("s1", "Body", "typography"), option("s2", "Large", "typography", "text-lg"))
    writes.length = 0
    const radio = opened("typography").body.querySelectorAll('[role="radio"]')[1]
    radio.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    assert.ok(writes.length > 0, "Enter on a style wrote nothing")
  })

  check("Delete removes the style and nothing else", () => {
    withStyles(option("s1", "Body", "typography"), option("s2", "Brand", "fill"))
    click(opened("typography").body.querySelector('button[aria-label="Delete Body"]'))
    const ids = surface.getState().optionSets[KEY]?.options.map((o) => o.id) ?? []
    assert.ok(!ids.includes("s1"))
    assert.ok(ids.includes("s2"))
  })

  check("the toggle and an existing + share one header strip, and styles sit above the body", () => {
    withStyles(option("s1", "Body", "typography"))
    opened("typography")
    const add = globalThis.document.createElement("button")
    add.setAttribute("aria-label", "Add fill")
    const body = globalThis.document.createElement("div")
    body.className = "own-body"
    const node = surface.styledSection(context, "typography", "Typography", body, add)
    const strip = node.querySelector(".de-section-actions .de-style-actions")
    assert.ok(strip, "no shared header strip")
    assert.deepEqual(
      Array.from(strip.children).map((b) => b.getAttribute("aria-label")),
      ["Text styles", "Add fill"]
    )
    const block = node.querySelector(".de-style-block")
    assert.ok(block.compareDocumentPosition(body) & window.Node.DOCUMENT_POSITION_FOLLOWING)
  })

  check("each design section carries its own scope's toggle", () => {
    withStyles()
    const expected = [
      ["typographySection", "Text styles"],
      ["fillSection", "Color styles"],
      ["strokeSection", "Stroke styles"],
      ["effectsSection", "Effect styles"],
      ["appearanceSection", "Appearance styles"],
      ["unifiedLayoutSection", "Layout styles"],
    ]
    // The sections reach for DOM constructors as globals, which JSDOM keeps on `window`.
    for (const name of ["Node", "HTMLElement", "HTMLInputElement", "SVGElement", "Element", "getComputedStyle", "requestAnimationFrame", "CSS"]) {
      if (!(name in globalThis) && name in window) globalThis[name] = window[name]
    }
    globalThis.requestAnimationFrame ??= (callback) => setTimeout(callback, 0)
    globalThis.cancelAnimationFrame ??= (handle) => clearTimeout(handle)
    // The fixture is `<p>Hello</p>`: no border and no shadow, so Stroke and
    // Effects are Figma's empty header and `+`, with no toggle until a style
    // exists. Fill is not empty, because the text colour is its fill.
    const empty = new Set(["strokeSection", "effectsSection"])
    for (const [name, label] of expected) {
      const node = surface[name](context)
      assert.ok(node, `${name} drew nothing`)
      const toggle = node.querySelector(".de-section-actions .de-style-toggle")
      if (empty.has(name)) {
        assert.equal(node.getAttribute("data-de-empty"), "true", `${name} is not drawn empty`)
        assert.equal(toggle, null, `${name} offers styles with none saved`)
        continue
      }
      assert.equal(toggle?.getAttribute("aria-label"), label, `${name} has no styles toggle`)
    }
    // A saved style brings the toggle back, so the header stays the way in.
    withStyles(option("s1", "Hairline", "stroke"), option("s2", "Lifted", "effects"))
    for (const [name, label] of [["strokeSection", "Stroke styles"], ["effectsSection", "Effect styles"]]) {
      const toggle = surface[name](context).querySelector(".de-section-actions .de-style-toggle")
      assert.equal(toggle?.getAttribute("aria-label"), label, `${name} hid its saved styles`)
    }
  })

  withStyles()
  globalThis.fetch = originalFetch
  element.remove()
}

/**
 * The left panel's Controls pane — the docked replacement for the window.
 *
 * Driven through the real `controlsTab` rather than by calling its internals,
 * because most of what changed here is wiring: whether the pane needs a
 * selection to exist at all, whether the scope chips reach the store the right
 * panel's button also writes, and whether the buttons in an empty state are
 * joined up to the field or the chip that caused it.
 */
async function controlsPaneCases(surface) {
  console.log("\nThe Controls pane, in the left panel")

  const { window } = globalThis
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

  let selection = null
  const editor = {
    apiBase: "http://127.0.0.1:0/api",
    toast() {},
    getState: surface.getState,
    setState: surface.setState,
    subscribe: surface.subscribe,
    primarySelection: () => selection,
  }

  window.__STORE = stubStore(MANY, MANY_VISIBLE)
  surface.setState({ controlsScope: "all" })
  const tab = surface.controlsTab(editor)
  window.document.body.append(tab.node)
  tab.update()

  const filter = () => tab.node.querySelector(".de-opt-filter")
  const chip = (label) =>
    Array.from(tab.node.querySelectorAll('[role="radio"]')).find(
      (button) => button.textContent.trim() === label
    )
  const empty = () => tab.node.querySelector(".de-empty")
  const rows = () => tab.node.querySelectorAll(".de-opt-row")
  const press = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))

  /*
   * The requirement the deleted window's own header gave as the reason it
   * mounted on `document.body`: a list of everything the app exposes must not
   * require picking something first. It is satisfied here by a pane in a tab
   * strip, which is what made the window redundant rather than merely ugly.
   */
  check("the list is fully readable with nothing selected", () => {
    assert.equal(editor.primarySelection(), null)
    assert.ok(rows().length > 0, "the pane needs a selection to show anything")
    assert.equal(empty(), null)
  })

  check("nothing is mounted over the app, and nothing here is a dialog", () => {
    assert.equal(window.document.querySelector(".de-opt-window"), null)
    assert.equal(window.document.querySelector(".de-options-root"), null)
    assert.equal(tab.node.querySelector('[role="dialog"]'), null)
    assert.equal(tab.node.getAttribute("role"), null)
  })

  /*
   * A native `disabled` would take the chip out of the accessibility tree's
   * reach and take the explanation with it. The chip stays, the reason is on
   * screen beside it, and pressing it changes nothing.
   */
  check("with nothing selected the element scope is refused out loud, not removed", () => {
    const element = chip("This element")
    assert.equal(element.getAttribute("aria-disabled"), "true")
    assert.equal(element.disabled, false, "the chip is natively disabled")
    const reason = tab.node.querySelector(".de-opt-reason")
    assert.equal(reason.hidden, false)
    assert.match(reason.textContent, RECOVERY)
    press(element)
    assert.equal(surface.getState().controlsScope, "all")
    assert.equal(chip("All").getAttribute("aria-checked"), "true")
  })

  check("selecting an element makes the scope available and takes the reason away", () => {
    const node = window.document.createElement("div")
    window.document.body.append(node)
    selection = { key: "k", element: node, componentName: "Card", tagName: "div", source: null }
    tab.update()
    assert.equal(chip("This element").getAttribute("aria-disabled"), "false")
    assert.equal(tab.node.querySelector(".de-opt-reason").hidden, true)
    node.remove()
  })

  /*
   * Bindings are opt-in, so "this element" finding nothing is an ordinary state
   * rather than a fault — which means it has to say what bindings are and hand
   * back the view that does have rows in it.
   */
  check("a scope that matches nothing explains itself and offers the way back", () => {
    const node = window.document.createElement("div")
    window.document.body.append(node)
    selection = { key: "k", element: node, componentName: "Card", tagName: "div", source: null }
    press(chip("This element"))
    assert.equal(surface.getState().controlsScope, "selection")
    assert.equal(rows().length, 0)
    const text = empty().textContent
    assert.match(text, /config/i, `the empty scope does not say where bindings come from: ${text}`)
    const back = empty().querySelector("button")
    assert.ok(back, "a scope with nothing in it offers no way out of itself")
    press(back)
    assert.equal(surface.getState().controlsScope, "all")
    assert.ok(rows().length > 0, "the rows did not come back")
    node.remove()
  })

  check("scoping to a bound element keeps its controls and drops the rest", () => {
    const node = window.document.createElement("div")
    node.setAttribute("data-card", "")
    window.document.body.append(node)
    selection = { key: "k", element: node, componentName: "Card", tagName: "div", source: null }
    const all = rows().length
    press(chip("This element"))
    assert.ok(rows().length > 0, "a bound element scoped to nothing")
    assert.ok(rows().length < all, "scoping the list did not prune it")
    press(chip("All"))
    node.remove()
    selection = null
    tab.update()
  })

  check("a filter that matches nothing hands back the control that undoes it", () => {
    filter().value = "zzzz"
    filter().dispatchEvent(new window.Event("input", { bubbles: true }))
    const miss = empty()
    assert.match(miss.textContent, /zzzz/, "the miss does not name what was typed")
    assert.equal(miss.getAttribute("role"), "status")
    const clear = miss.querySelector("button")
    assert.ok(clear, "a filter that matched nothing offers no way out of itself")
    press(clear)
    assert.equal(filter().value, "", "the button in the empty state does not clear the filter")
    assert.ok(rows().length > 0, "the rows did not come back")
    // Pressing it is what removes it from the document, so focus has to land
    // somewhere deliberate or the keyboard is dropped on the pane's body.
    assert.equal(window.document.activeElement, filter())
  })

  check("a host with no control panel gets a headline, a reason and a way forward", () => {
    delete window.__STORE
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    try {
      tab.update()
      const state = empty()
      assert.equal(state.getAttribute("role"), "status")
      const title = state.querySelector(".de-empty-title")
      assert.ok(title, "no headline over the explanation")
      // The reason alone: the headline's text runs straight into it in
      // textContent, which would hide a reason that opens on its verb.
      assert.match(state.textContent.slice(title.textContent.length), RECOVERY)
      assert.doesNotMatch(state.textContent, RAW_DIAGNOSTIC)
    } finally {
      globalThis.__DEZZI_CONFIG__ = config
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
    }
  })

  /*
   * Invariant 5, scoped to what a rebuild can actually reach. The filter and
   * the chips outlive every render, so typing must not block the repaint the
   * typing asked for; a control inside a row must.
   */
  check("a rebuild is declined only while a row control holds focus", () => {
    tab.update()
    const input = tab.node.querySelector(".de-opt-input")
    assert.ok(input, "no editable row to hold focus")
    input.focus()
    filter().value = "zzzz"
    tab.update()
    assert.equal(empty(), null, "the pane rebuilt out from under a focused field")
    filter().value = ""
    filter().focus()
    tab.update()
    assert.ok(rows().length > 0, "typing in the filter blocked the render it asked for")
  })

  /*
   * One row, one control. Every row used to print a type eyebrow, the dot path
   * and a "Delete this control?" link; each kind now draws the control a
   * designer expects and nothing else.
   */
  const row = (label) =>
    Array.from(rows()).find((node) => node.querySelector(".de-opt-label")?.textContent === label)
  const openAll = () => {
    for (const details of tab.node.querySelectorAll("details.de-opt-folder")) details.open = true
  }

  check("a row is its label and its control, with no path, type or delete link", () => {
    tab.update()
    openAll()
    const text = tab.node.querySelector(".de-opt-body").textContent
    assert.doesNotMatch(text, /Delete this control|named choices|Changes apply/)
    assert.equal(tab.node.querySelector(".de-opt-path, .de-opt-type, .de-opt-note"), null)
    // The dot path is a developer's address: kept on the row, out of the tooltip.
    const scale = row("scale")
    assert.equal(scale.dataset.path, "Overview.Hover.hoverScale")
    assert.doesNotMatch(scale.querySelector(".de-opt-label").title, /Overview/)
    // And no bare count beside a section's name.
    assert.equal(tab.node.querySelector(".de-opt-count"), null)
  })

  // The label an agent's raw key became is the designer's; the key is the
  // agent's and the code's, so it stays one hover away (lead decision, Dec 4).
  check("a label made from a raw key shows the key as its tooltip; a given label shows none", () => {
    const keyed = {
      "Card.hoverPreset": { type: "STRING", value: "Lift" },
      "Card.labelled": { type: "BOOLEAN", label: "Has a label", value: true },
    }
    window.__STORE = stubStore(keyed, Object.keys(keyed))
    try {
      tab.update()
      openAll()
      const raw = row("Hover preset")?.querySelector(".de-opt-label")
      assert.ok(raw, "the raw key did not read as words")
      assert.equal(raw.title, "hoverPreset", "the raw key is not in the tooltip")
      assert.equal(row("Has a label").querySelector(".de-opt-label").title, "", "a label the app gave got a tooltip")
    } finally {
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
    }
  })

  check("an on/off option is a switch, and the whole line flips it", () => {
    const store = stubStore(MANY, MANY_VISIBLE)
    window.__STORE = store
    tab.update()
    openAll()
    const collapsed = row("collapsed")
    const toggle = collapsed.querySelector('[role="switch"]')
    assert.ok(toggle, "a boolean is not drawn as a switch")
    assert.equal(toggle.getAttribute("aria-checked"), "false")
    press(collapsed.querySelector(".de-opt-label"))
    assert.equal(toggle.getAttribute("aria-checked"), "true")
    assert.deepEqual(store.writes, [["Sidebar.Width.collapsed", true]])
    press(toggle)
    assert.equal(toggle.getAttribute("aria-checked"), "false")
    assert.deepEqual(store.writes.at(-1), ["Sidebar.Width.collapsed", false])
  })

  check("a bounded number is a slider and a field that clamps", () => {
    const store = stubStore(MANY, MANY_VISIBLE)
    window.__STORE = store
    tab.update()
    openAll()
    const scale = row("scale")
    const slider = scale.querySelector('input[type="range"]')
    assert.ok(slider, "a bounded number drew no slider")
    assert.equal(slider.min, "1")
    assert.equal(slider.max, "1.2")
    slider.value = "1.1"
    slider.dispatchEvent(new window.Event("input", { bubbles: true }))
    assert.deepEqual(store.writes.at(-1), ["Overview.Hover.hoverScale", 1.1])
    const field = scale.querySelector(".de-opt-input--number")
    assert.equal(field.value, "1.1", "the field did not follow the slider")
    field.value = "9"
    field.dispatchEvent(new window.Event("change", { bubbles: true }))
    assert.deepEqual(store.writes.at(-1), ["Overview.Hover.hoverScale", 1.2], "the field did not clamp")
    // An unbounded number is the field alone.
    assert.equal(row("bar width").querySelector('input[type="range"]'), null)
  })

  check("a few choices are chips, with a swatch when the value is a color", () => {
    tab.update()
    openAll()
    const surfaceRow = row("surface")
    const chips = surfaceRow.querySelectorAll(".de-opt-chip")
    assert.equal(chips.length, 2)
    assert.ok(chips[0].querySelector(".de-opt-swatch"), "a color choice has no swatch")
    assert.equal(chips[0].getAttribute("aria-pressed"), "true")
    // Nine choices are a menu rather than a wall of chips.
    const density = row("density")
    assert.equal(density.querySelectorAll(".de-opt-chip").length, 0)
    assert.equal(density.querySelector("select")?.value, "2")
    assert.ok(density.querySelector(".de-opt-line > .de-select-shell"), "long choice lists render inline beside their label")
  })

  check("long or 4+ choice labels use an inline select instead of wrapping into a wall of chips", () => {
    const store = stubStore(
      {
        "App.cuj": {
          type: "SELECT",
          label: "CUJs",
          value: "build",
          settings: {
            keys: ["Build mode", "Plan mode (post MVP)", "Collaboration: Person B", "Commenting"],
            values: ["build", "plan", "collab", "comment"],
          },
        },
        "App.theme": {
          type: "SELECT",
          label: "Theme",
          value: "light",
          settings: { keys: ["System", "Light", "Dark"], values: ["system", "light", "dark"] },
        },
      },
      ["App.cuj", "App.theme"]
    )
    window.__STORE = store
    try {
      tab.update()
      openAll()
      const cuj = row("CUJs")
      assert.equal(cuj.querySelectorAll(".de-opt-chip").length, 0, "4+ long choices rendered as chips")
      assert.ok(cuj.querySelector(".de-opt-line > .de-select-shell select"), "4+ long choices did not render as an inline select")
      const theme = row("Theme")
      assert.equal(theme.querySelectorAll(".de-opt-chip").length, 3, "3 short choices should stay a segmented rail")
      assert.equal(theme.querySelector("select"), null)
    } finally {
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
    }
  })

  check("a hex color is a well that opens the color popover, and its text writes through", () => {
    const store = stubStore(MANY, MANY_VISIBLE)
    window.__STORE = store
    tab.update()
    openAll()
    const accent = row("accent")
    assert.equal(accent.querySelector('input[type="color"]'), null, "the native color input is back")
    const well = accent.querySelector("button.de-color-well")
    assert.ok(well, "a hex color drew no well")
    assert.equal(well.getAttribute("aria-label"), "Pick a color for accent")
    press(well)
    const card = window.document.querySelector(".de-token-popover")
    assert.ok(card?.querySelector(".de-cpop"), "the well opened no colour popover")
    assert.equal(card.querySelector(".de-token-list"), null, "an option's popover listed tokens")
    assert.equal(card.querySelector(".de-token-popover-title").textContent, "accent")
    const area = card.querySelector(".de-cpop-area")
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 120, right: 240, bottom: 120 })
    const at = (type, x, y) =>
      area.dispatchEvent(new window.PointerEvent(type, { bubbles: true, button: 0, buttons: 1, pointerId: 1, clientX: x, clientY: y }))
    const before = store.writes.length
    at("pointerdown", 240, 0)
    at("pointermove", 120, 60)
    at("pointerup", 120, 60)
    const sent = store.writes.slice(before)
    // Down and the last frame preview through the control; the release sends the final value once more.
    assert.equal(sent.length, 3, `the drag sent ${sent.length} values`)
    assert.ok(sent.every(([path, value]) => path === "Theme.accent" && /^#[0-9a-f]{6}$/.test(value)), JSON.stringify(sent))
    assert.equal(sent[1][1], sent[2][1], "the release did not send the last previewed value")
    assert.equal(window.document.querySelector(".de-token-popover"), card, "the release closed the popover")
    window.document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }))
    assert.equal(window.document.querySelector(".de-token-popover"), null, "an outside press left it open")

    const text = row("accent").querySelector(".de-opt-input--color")
    text.value = "#ff0000"
    text.dispatchEvent(new window.Event("change", { bubbles: true }))
    assert.deepEqual(store.writes.at(-1), ["Theme.accent", "#ff0000"])
  })

  await checkAsync("Escape during a drag puts the start value back, though the pane rebuilt mid-drag", async () => {
    const data = { ...MANY, "Theme.accent": { ...MANY["Theme.accent"] } }
    const store = stubStore(data, MANY_VISIBLE)
    // A host store applies each write and the pane rebuilds from it, as leva does.
    const set = store.setValueAtPath
    store.getData = () => ({ ...data })
    store.setValueAtPath = (path, value) => {
      set(path, value)
      if (data[path]) data[path] = { ...data[path], value }
    }
    window.__STORE = store
    tab.update()
    openAll()
    const start = data["Theme.accent"].value
    // The popover's re-find runs on a MutationObserver, which a browser always has.
    const observer = globalThis.MutationObserver
    globalThis.MutationObserver = window.MutationObserver
    press(row("accent").querySelector("button.de-color-well"))
    globalThis.MutationObserver = observer
    const area = window.document.querySelector(".de-cpop-area")
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 120, right: 240, bottom: 120 })
    area.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, pointerId: 1, clientX: 200, clientY: 10 }))
    assert.notEqual(data["Theme.accent"].value, start, "the drag previewed nothing")
    tab.update()
    // The popover finds the rebuilt row on the next mutation callback.
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(window.document.querySelector(".de-cpop"), "the rebuild closed the popover")
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    assert.equal(data["Theme.accent"].value, start, `Escape left ${data["Theme.accent"].value}`)
    assert.equal(store.writes.at(-1)[1], start)
    window.document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }))
  })

  check("an oklch color offers the well too, and keeps its notation", () => {
    const store = stubStore(
      { ...MANY, "Theme.accent": { type: "COLOR", label: "accent", value: "oklch(0.6 0.2 250)" } },
      MANY_VISIBLE
    )
    window.__STORE = store
    tab.update()
    openAll()
    const well = row("accent").querySelector("button.de-color-well")
    assert.ok(well, "an oklch value drew no well")
    press(well)
    const area = window.document.querySelector(".de-cpop-area")
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 120, right: 240, bottom: 120 })
    area.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 30 }))
    area.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 30 }))
    assert.match(store.writes.at(-1)[1], /^oklch\(/)
    window.document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }))
  })

  check("text is a field of its own, and a value it cannot edit is read-only", () => {
    tab.update()
    openAll()
    const title = row("title").querySelector(".de-opt-input--text")
    assert.equal(title?.value, "Turn your retail data into an app")
    const offset = row("offset")
    assert.equal(offset.querySelector("input, select, button"), null)
    assert.match(offset.querySelector(".de-opt-value").textContent, /"x":1/)
  })

  check("a long list shows the filter; a list with bindings shows the scope switch", () => {
    tab.update()
    assert.equal(filter().hidden, false, `${rows().length} options and no filter`)
    assert.equal(tab.node.querySelector(".de-opt-scope").hidden, false)
  })

  check("a lone section of prototype options starts open, like a leva panel", () => {
    window.__STORE = stubStore(
      {
        "Card layout options.full": { type: "BOOLEAN", label: "Full-height canvas", value: false },
        "Card layout options.journey": { type: "BOOLEAN", label: "Show journey controls", value: true },
      },
      ["Card layout options.full", "Card layout options.journey"]
    )
    try {
      tab.update()
      const sections = tab.node.querySelectorAll(".de-opt-body > details.de-opt-folder")
      assert.equal(sections.length, 1)
      assert.equal(sections[0].open, true, "the only section is folded shut")
      assert.equal(rows().length, 2)
      assert.equal(tab.node.querySelectorAll('.de-opt-row [role="switch"]').length, 2)
      // Three toggles need neither a filter nor a scope switch over them.
      assert.equal(filter().hidden, true, "a two-row list grew a filter")
      assert.equal(tab.node.querySelector(".de-opt-scope").hidden, true, "unbound options grew a scope switch")
    } finally {
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
    }
  })

  check("a short list opens every section, and a section the reader shut stays shut", () => {
    tab.update()
    const sections = () => Array.from(tab.node.querySelectorAll(".de-opt-body > details.de-opt-folder"))
    assert.ok(sections().length > 1)
    assert.ok(sections().every((section) => section.open), "a short list hid its options behind folds")
    sections()[0].open = false
    sections()[0].dispatchEvent(new window.Event("toggle"))
    tab.update()
    assert.equal(sections()[0].open, false, "a rebuild reopened the section the reader shut")
    sections()[0].open = true
    sections()[0].dispatchEvent(new window.Event("toggle"))
  })

  check("a long list starts with its sections folded, so it reads as a map", () => {
    const long = {}
    for (let section = 0; section < 5; section += 1) {
      for (let row = 0; row < 6; row += 1) {
        long[`Section ${section}.row${row}`] = { type: "BOOLEAN", label: `Option ${row}`, value: false }
      }
    }
    window.__STORE = stubStore(long, Object.keys(long))
    try {
      tab.update()
      const sections = Array.from(tab.node.querySelectorAll(".de-opt-body > details.de-opt-folder"))
      assert.equal(sections.length, 5)
      assert.ok(sections.every((section) => !section.open), "thirty options opened as one wall")
      assert.equal(tab.node.querySelector(".de-opt-foot").hidden, true, "footer showed with no host actions")
    } finally {
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
    }
  })

  await checkAsync("host panel Save, Copy, Reset and folder Replay work from Design options and persist across reload", async () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete window.__STORE

    const DEFAULTS = { theme: "light", pad: 160 }
    const savedStorage = new Map()
    const log = []

    const mountProtoPanel = () => {
      const saved = savedStorage.has("proto:saved") ? { ...DEFAULTS, ...savedStorage.get("proto:saved") } : { ...DEFAULTS }
      let hasSaved = savedStorage.has("proto:saved")
      const state = { ...saved }
      const panel = window.document.createElement("aside")
      panel.setAttribute("data-leva", "")
      panel.setAttribute("data-ctrl-panel", "")
      panel.setAttribute("data-collapsed", "1")
      panel.setAttribute("aria-label", "Prototype controls")
      panel.innerHTML = `
        <section data-folder="design">
          <button type="button" data-folder-btn="design"><span>Design</span></button>
          <div class="leva-row">
            <span class="leva-lbl" id="p-theme">Theme</span>
            <div role="group" aria-labelledby="p-theme">
              <button type="button" data-theme="light" aria-pressed="${state.theme === "light"}">Light</button>
              <button type="button" data-theme="dark" aria-pressed="${state.theme === "dark"}">Dark</button>
            </div>
          </div>
        </section>
        <section data-folder="sections">
          <button type="button" data-folder-btn="sections"><span>Sections</span></button>
          <div class="leva-row">
            <label for="p-pad">Padding</label>
            <input id="p-pad" type="range" min="24" max="240" step="1" value="${state.pad}">
          </div>
        </section>
        <section data-folder="reveal">
          <button type="button" data-folder-btn="reveal"><span>Reveal</span></button>
          <button type="button" data-leva-replay>Replay</button>
          <div role="group" aria-label="Reveal mode">
            <button type="button" aria-pressed="true">Blur</button>
            <button type="button" aria-pressed="false">Skeleton</button>
          </div>
        </section>
        <div class="leva-foot">
          <button type="button" data-leva-save>Save</button>
          <button type="button" data-leva-copy aria-label="Copy a link with the current values">Copy</button>
          <button type="button" data-leva-reset>Reset</button>
        </div>
      `
      const saveBtn = panel.querySelector("[data-leva-save]")
      const copyBtn = panel.querySelector("[data-leva-copy]")
      const resetBtn = panel.querySelector("[data-leva-reset]")
      const padIn = panel.querySelector("#p-pad")
      const sync = () => {
        const dirty = state.theme !== saved.theme || state.pad !== saved.pad
        const atDefault = state.theme === DEFAULTS.theme && state.pad === DEFAULTS.pad && !hasSaved
        panel.dataset.dirty = dirty ? "1" : "0"
        resetBtn.disabled = atDefault
        saveBtn.textContent = dirty ? "Save" : hasSaved ? "Saved" : "Save"
        panel.querySelectorAll("[data-theme]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.theme === state.theme)))
        padIn.value = String(state.pad)
      }
      panel.querySelectorAll("[data-theme]").forEach((btn) => {
        btn.addEventListener("click", () => { state.theme = btn.dataset.theme; sync() })
      })
      padIn.addEventListener("input", () => { state.pad = Number(padIn.value); sync() })
      saveBtn.addEventListener("click", () => {
        Object.assign(saved, state)
        hasSaved = true
        savedStorage.set("proto:saved", { ...saved })
        log.push(["save", { ...saved }])
        sync()
      })
      copyBtn.addEventListener("click", () => {
        copyBtn.textContent = "Copied"
        log.push(["copy", { ...state }])
      })
      resetBtn.addEventListener("click", () => {
        Object.assign(state, DEFAULTS)
        Object.assign(saved, DEFAULTS)
        hasSaved = false
        savedStorage.delete("proto:saved")
        log.push(["reset"])
        sync()
      })
      panel.querySelector("[data-leva-replay]").addEventListener("click", () => log.push(["replay"]))
      sync()
      window.document.body.append(panel)
      return { panel, state }
    }

    let mounted = mountProtoPanel()
    await new Promise((resolve) => setTimeout(resolve, 300))
    try {
      tab.update()
      const foot = tab.node.querySelector(".de-opt-foot")
      assert.equal(foot.hidden, false, "host panel actions did not render in footer")
      const footBtns = () => Array.from(foot.querySelectorAll("button"))
      assert.deepEqual(footBtns().map((b) => b.textContent.trim()), ["Reset", "Copy", "Save"], "footer order should put Reset first and Save last")
      assert.equal(footBtns()[0].getAttribute("aria-disabled"), "true", "Reset should be aria-disabled at default")
      assert.equal(footBtns()[2].dataset.dirty, "false", "Save should start clean")

      // Folder Replay action runs without folding Reveal.
      const revealFolder = Array.from(tab.node.querySelectorAll("details.de-opt-folder")).find(
        (d) => d.querySelector(".de-opt-folder-name")?.textContent === "Reveal"
      )
      revealFolder.open = true
      const replayBtn = revealFolder.querySelector(".de-opt-folder-act")
      assert.equal(replayBtn?.textContent, "Replay")
      press(replayBtn)
      assert.deepEqual(log.at(-1), ["replay"])
      assert.equal(revealFolder.open, true, "clicking folder action collapsed the folder")

      // Change Theme -> Dark and Padding -> 96 in Dezzi's Design options pane.
      const darkChip = Array.from(row("Theme").querySelectorAll(".de-opt-chip")).find((b) => b.textContent.trim() === "Dark")
      press(darkChip)
      const padSlider = row("Padding").querySelector('input[type="range"]')
      padSlider.value = "96"
      padSlider.dispatchEvent(new window.Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 300))
      tab.update()
      assert.equal(footBtns()[0].getAttribute("aria-disabled"), "false", "Reset did not enable after editing")
      assert.equal(footBtns()[2].dataset.dirty, "true", "Save did not mark dirty after editing")

      // Click Save in Dezzi's footer -> saves directly into the prototype!
      press(footBtns()[2])
      await new Promise((resolve) => setTimeout(resolve, 300))
      tab.update()
      assert.deepEqual(log.at(-1), ["save", { theme: "dark", pad: 96 }])
      assert.equal(footBtns()[2].textContent, "Saved")
      assert.equal(footBtns()[2].dataset.dirty, "false")

      // Click Copy in Dezzi's footer.
      press(footBtns()[1])
      await new Promise((resolve) => setTimeout(resolve, 300))
      tab.update()
      assert.deepEqual(log.at(-1), ["copy", { theme: "dark", pad: 96 }])
      assert.equal(footBtns()[1].textContent, "Copied")

      // Simulate page reload: remove panel, mount a fresh one reading prototype's saved storage.
      mounted.panel.remove()
      mounted = mountProtoPanel()
      await new Promise((resolve) => setTimeout(resolve, 300))
      tab.update()
      assert.equal(mounted.state.theme, "dark", "saved theme did not survive prototype reload")
      assert.equal(mounted.state.pad, 96, "saved padding did not survive prototype reload")
      assert.equal(row("Padding").querySelector(".de-opt-input--number").value, "96")

      // Click Reset in Dezzi's footer -> clears saved storage and restores defaults.
      press(footBtns()[0])
      await new Promise((resolve) => setTimeout(resolve, 300))
      tab.update()
      assert.deepEqual(log.at(-1), ["reset"])
      assert.equal(savedStorage.has("proto:saved"), false)
      assert.equal(row("Padding").querySelector(".de-opt-input--number").value, "160")
      assert.equal(footBtns()[0].getAttribute("aria-disabled"), "true")
    } finally {
      mounted.panel.remove()
      globalThis.__DEZZI_CONFIG__ = config
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })

  check("a published store Save as default button with onClick and optional store save/reset hooks work from Design options", () => {
    const config = globalThis.__DEZZI_CONFIG__
    globalThis.__DEZZI_CONFIG__ = {}
    delete window.__STORE
    const fired = []
    const store = stubStore(
      {
        "Card.blur": { type: "NUMBER", label: "Blur", value: 12, min: 0, max: 40, step: 1 },
        "Card.save": { type: "BUTTON", label: "Save as default", settings: { onClick: () => fired.push("folder-save") } },
      },
      ["Card.blur", "Card.save"]
    )
    store.save = () => fired.push("store-save")
    store.reset = () => fired.push("store-reset")
    window.__DEZZI_CONTROLS__ = store
    try {
      tab.update()
      const cardFolder = tab.node.querySelector("details.de-opt-folder")
      const saveFolderBtn = cardFolder.querySelector(".de-opt-folder-act")
      assert.equal(saveFolderBtn?.textContent, "Save default")
      press(saveFolderBtn)
      assert.deepEqual(fired, ["folder-save"])
      const foot = tab.node.querySelector(".de-opt-foot")
      assert.equal(foot.hidden, false)
      const btns = Array.from(foot.querySelectorAll("button"))
      assert.deepEqual(btns.map((b) => b.textContent.trim()), ["Reset", "Save"])
      press(btns[1])
      press(btns[0])
      assert.deepEqual(fired, ["folder-save", "store-save", "store-reset"])
    } finally {
      delete window.__DEZZI_CONTROLS__
      globalThis.__DEZZI_CONFIG__ = config
      window.__STORE = stubStore(MANY, MANY_VISIBLE)
    }
  })

  tab.node.remove()
  delete window.__STORE
  globalThis.fetch = originalFetch
}

/**
 * The saved-styles load, as the machine `options/store.ts` describes.
 *
 * A PUT replaces the whole set for a key on the server, so the failure under
 * test is the silent one: a GET that failed (or had not answered yet) left the
 * client with no sets, the next save built its set from nothing, and the PUT
 * erased every style already persisted for that element. Each case gets its
 * own module graph, because the store is one per session.
 */
async function storeLoadCases() {
  console.log("\nSaved styles load before anything is sent")

  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export { optionsStore, BASELINE_OPTION_ID } from "./src/options/store"
        export { STYLE_SCOPES } from "./src/options/scopes"
        export { getState } from "./src/core/store"
      `,
      resolveDir: PACKAGE_DIR,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  let graph = 0
  /** A fresh store, so each case starts from `idle`. */
  const fresh = () =>
    import(`data:text/javascript;base64,${Buffer.from(`${bundled.outputFiles[0].text}\n// ${++graph}`).toString("base64")}`)

  const originalFetch = globalThis.fetch
  // A failed load is logged with its stack, which here is a whole bundle long.
  const originalWarn = console.warn
  console.warn = () => {}
  const KEY = "load-cases:card"
  const kept = { id: "kept", name: "Text style 1", className: "text-lg", style: {}, createdAt: 1, scope: "typography" }
  const persisted = () => ({ [KEY]: { key: KEY, label: "Card", options: [clone(kept)] } })
  const clone = (value) => JSON.parse(JSON.stringify(value))

  /** A server whose GET answers what the case says, when the case says. */
  function serverFor() {
    const server = { calls: [], get: "fail", gate: null }
    globalThis.fetch = async (url, init = {}) => {
      const method = (init.method ?? "GET").toUpperCase()
      server.calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null })
      if (method === "GET") {
        if (server.gate) await server.gate
        if (server.get === "fail") throw new Error("Failed to fetch")
        return { ok: true, json: async () => clone(server.get) }
      }
      return { ok: true, json: async () => ({}) }
    }
    server.puts = () => server.calls.filter((call) => call.method === "PUT")
    return server
  }
  const element = () => {
    const node = document.createElement("p")
    node.className = "text-sm font-bold"
    node.textContent = "Hello"
    document.body.append(node)
    return node
  }
  const writer = { applyClasses() {}, applyStyles() {}, applyText() {} }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  await checkAsync("after a failed load, a save does not erase the styles already saved", async () => {
    const m = await fresh()
    const server = serverFor()
    const toasts = []
    const store = m.optionsStore({ apiBase: "http://127.0.0.1:0/api", toast: (message, kind) => toasts.push({ message, kind }) })
    await store.ready()

    // Still down: the save shows at once and sends nothing.
    const selection = { element: element(), key: KEY, componentName: "Card", tagName: "p", source: null }
    const first = store.saveScoped(selection, writer, "typography")
    assert.ok(m.getState().optionSets[KEY].options.some((option) => option.id === first.id), "the save did not show")
    await settle()
    await settle()
    assert.equal(server.puts().length, 0, "a set built from nothing was sent over the persisted one")
    assert.deepEqual(toasts.at(-1), { message: "Could not save this style. Try again.", kind: "error" })
    assert.equal(store.loadState().kind, "failed")
    assert.match(store.loadState().reason, /Failed to fetch/)

    // Back up: the next save asks again, and both saves land on top of what the file held.
    server.get = persisted()
    const second = store.saveScoped(selection, writer, "fill")
    await store.ready()
    await settle()
    assert.equal(store.loadState().kind, "ready")
    const puts = server.puts()
    assert.equal(puts.length, 1, "one PUT for the key, after the load")
    const ids = puts[0].body.options.map((option) => option.id)
    assert.ok(ids.includes("kept"), `the persisted style was erased: ${ids.join(", ")}`)
    assert.ok(ids.includes(first.id) && ids.includes(second.id), "a save made while the load was failing was lost")
    assert.deepEqual(m.getState().optionSets[KEY].options.map((option) => option.id), ids)
  })

  await checkAsync("a load that answers after a save keeps the save", async () => {
    const m = await fresh()
    const server = serverFor()
    let release = () => {}
    server.gate = new Promise((resolve) => (release = resolve))
    server.get = persisted()
    const store = m.optionsStore({ apiBase: "http://127.0.0.1:0/api", toast() {} })
    const loading = store.ready()
    const selection = { element: element(), key: KEY, componentName: "Card", tagName: "p", source: null }
    const saved = store.saveScoped(selection, writer, "typography")
    assert.equal(server.puts().length, 0, "sent before the persisted sets were known")
    release()
    await loading
    await settle()
    const shown = m.getState().optionSets[KEY].options.map((option) => option.id)
    assert.ok(shown.includes("kept") && shown.includes(saved.id), `the late load dropped the save: ${shown}`)
    assert.equal(server.puts().length, 1)
    assert.equal(store.loadState().kind, "ready")
  })

  await checkAsync("once loaded, an edit is sent at once and the load is asked for once", async () => {
    const m = await fresh()
    const server = serverFor()
    server.get = persisted()
    const store = m.optionsStore({ apiBase: "http://127.0.0.1:0/api", toast() {} })
    await Promise.all([store.ready(), store.ready()])
    assert.equal(server.calls.filter((call) => call.method === "GET").length, 1)
    store.rename(KEY, "kept", "Heading")
    assert.equal(server.puts().length, 1)
    assert.equal(server.puts()[0].body.options[0].name, "Heading")
  })

  /*
   * The scopes a style can carry are listed twice, once per side of the HTTP
   * boundary: `STYLE_SCOPES` here, and the set the server's normaliser keeps.
   * The browser half has no product reader of its own any more (the sections
   * name their scope directly), so the list stays as the one the server must
   * mirror, and this is what keeps the two from drifting.
   */
  await checkAsync("the server keeps exactly the scopes the editor can save", async () => {
    const m = await fresh()
    const { normalizeOptionSet } = await import(path.join(PACKAGE_DIR, "server/options-store.mjs"))
    const options = [...m.STYLE_SCOPES, "sparkle"].map((scope, index) => ({
      id: `o${index}`, name: scope, className: "", style: {}, createdAt: index, scope,
    }))
    const kept = normalizeOptionSet({ label: "Card", options }, "k").options
    assert.deepEqual(kept.filter((option) => "scope" in option).map((option) => option.scope), [...m.STYLE_SCOPES])
  })

  globalThis.fetch = originalFetch
  console.warn = originalWarn
}

/**
 * A control's saved default: one of the two writes that still reach a file.
 *
 * Driven through `controlRow`, the way a press reaches it, against a server
 * whose answers the case holds open. Each case uses its own control key: the
 * status is kept per URL for the whole session, which is half of what is under
 * test.
 */
async function controlDefaultCases(surface) {
  console.log("\nSaving a control's default to code")

  const { window } = globalThis
  const originalFetch = globalThis.fetch
  const toasts = []
  const editor = { apiBase: "http://127.0.0.1:0/api", toast: (message, kind) => toasts.push({ message, kind }) }
  let serial = 0
  const control = () => ({
    label: "Title",
    path: `Theme.title${++serial}`,
    type: "STRING",
    value: "Hello",
    valueText: "Hello",
    disabled: false,
    visible: true,
    selectors: [],
    relationship: null,
    defaultGroup: "Theme",
    defaultKey: `title${serial}`,
    canPersistDefault: true,
  })

  /** Every request, and a gate per method that holds its answer until released. */
  const server = { calls: [], answers: {}, gates: {} }
  const hold = (method) => {
    let release = () => {}
    server.gates[method] = new Promise((resolve) => (release = resolve))
    return () => {
      delete server.gates[method]
      release()
    }
  }
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase()
    server.calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null })
    const gate = server.gates[method]
    if (gate) await gate
    const answer = server.answers[method] ?? { ok: true, body: {} }
    if (answer.drop) throw new Error("Failed to fetch")
    return { ok: answer.ok, status: answer.ok ? 200 : 500, json: async () => answer.body }
  }
  const settle = async () => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const mount = (made = control()) => {
    const row = surface.controlRow(made, editor)
    document.body.append(row)
    const actions = row.querySelector(".de-opt-actions:last-child")
    const [tag, apply, remove] = actions.children
    return {
      made,
      row,
      tag,
      apply,
      remove,
      approach: () => actions.dispatchEvent(new window.MouseEvent("pointerenter")),
      writes: (method) => server.calls.filter((call) => call.method === method && call.url.includes(made.defaultKey)),
    }
  }
  const press = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  const reset = () => {
    server.answers = {}
    server.gates = {}
    toasts.length = 0
  }

  await checkAsync("before the row knows, Delete is unavailable and Apply is not", async () => {
    reset()
    const ui = mount()
    assert.equal(ui.tag.textContent, "source-linked")
    assert.equal(ui.apply.textContent, "Apply to code")
    assert.equal(ui.apply.disabled, false)
    assert.equal(ui.remove.disabled, true, "Delete offered to remove a default nobody knows exists")
    press(ui.remove)
    await settle()
    assert.equal(ui.writes("DELETE").length, 0)
    ui.row.remove()
  })

  await checkAsync("approaching the row reads the default once, and a saved one turns Delete on", async () => {
    reset()
    server.answers.GET = { ok: true, body: { exists: true } }
    const ui = mount()
    ui.approach()
    ui.approach()
    await settle()
    assert.equal(ui.writes("GET").length, 1, "each pass of the pointer read the source again")
    assert.equal(ui.tag.textContent, "saved")
    assert.equal(ui.apply.textContent, "Update default")
    assert.equal(ui.remove.disabled, false)
    ui.row.remove()
  })

  await checkAsync("a press while the write is out sends nothing more, and both buttons say so", async () => {
    reset()
    const ui = mount()
    const release = hold("PUT")
    press(ui.apply)
    await settle()
    assert.equal(ui.apply.disabled, true, "Apply stayed live with its write in flight")
    assert.equal(ui.remove.disabled, true)
    press(ui.apply)
    press(ui.apply)
    await settle()
    assert.equal(ui.writes("PUT").length, 1, "one press wrote the source file more than once")
    assert.deepEqual(ui.writes("PUT")[0].body, { value: "Hello" })
    release()
    await settle()
    assert.equal(ui.tag.textContent, "saved")
    assert.equal(ui.apply.disabled, false)
    assert.equal(ui.remove.disabled, false)
    assert.equal(toasts.at(-1).message, "Updated source default for Title")
    ui.row.remove()
  })

  await checkAsync("a read that answers after a save cannot put 'not saved' back", async () => {
    reset()
    server.answers.GET = { ok: true, body: { exists: false } }
    const ui = mount()
    const releaseRead = hold("GET")
    ui.approach()
    await settle()
    press(ui.apply)
    await settle()
    assert.equal(ui.tag.textContent, "saved")
    releaseRead()
    await settle()
    assert.equal(ui.tag.textContent, "saved", "the older read overwrote the newer write")
    assert.equal(ui.remove.disabled, false)
    ui.row.remove()
  })

  await checkAsync("Delete runs once, and afterwards the row says nothing is saved", async () => {
    reset()
    server.answers.GET = { ok: true, body: { exists: true } }
    const ui = mount()
    ui.approach()
    await settle()
    const release = hold("DELETE")
    press(ui.remove)
    await settle()
    assert.equal(ui.remove.disabled, true)
    assert.equal(ui.apply.disabled, true)
    press(ui.remove)
    await settle()
    assert.equal(ui.writes("DELETE").length, 1)
    release()
    await settle()
    assert.equal(ui.tag.textContent, "not saved")
    assert.equal(ui.apply.textContent, "Apply to code")
    assert.equal(ui.remove.disabled, true)
    assert.equal(toasts.at(-1).message, "Deleted the saved default for Title")
    ui.row.remove()
  })

  await checkAsync("a failed write puts the row back where it was and says so", async () => {
    reset()
    server.answers.GET = { ok: true, body: { exists: true } }
    const ui = mount()
    ui.approach()
    await settle()
    server.answers.PUT = { ok: false, body: {} }
    press(ui.apply)
    await settle()
    assert.equal(ui.tag.textContent, "saved")
    assert.equal(ui.apply.disabled, false)
    assert.equal(toasts.at(-1).kind, "error")
    assert.equal(toasts.at(-1).message.title, "Default not saved")
    server.answers.DELETE = { drop: true }
    press(ui.remove)
    await settle()
    assert.equal(ui.tag.textContent, "saved", "a failed delete claimed the default was gone")
    assert.equal(ui.remove.disabled, false)
    assert.match(toasts.at(-1).message, /Could not delete the saved default for Title/)
    ui.row.remove()
  })

  await checkAsync("a read that fails says the source is unavailable", async () => {
    reset()
    server.answers.GET = { drop: true }
    const ui = mount()
    ui.approach()
    await settle()
    assert.equal(ui.tag.textContent, "source unavailable")
    assert.equal(ui.remove.disabled, true)
    assert.match(toasts.at(-1).message, /Could not read the saved default for Title/)
    ui.row.remove()
  })

  await checkAsync("a rebuilt row starts from what the last one learned", async () => {
    reset()
    server.answers.GET = { ok: true, body: { exists: true } }
    const first = mount()
    first.approach()
    await settle()
    first.row.remove()
    const again = mount(first.made)
    assert.equal(again.tag.textContent, "saved")
    assert.equal(again.remove.disabled, false)
    again.approach()
    await settle()
    assert.equal(again.writes("GET").length, 1, "the rebuilt row read the file again")
    again.row.remove()
  })

  globalThis.fetch = originalFetch
}

/*
 * A render refused under focus is owed, and paid when focus leaves the rows.
 * Pressing a chip focuses it and writes the host's store; rows that depend on
 * that value used to stay as they were until some unrelated write repainted.
 */
async function owedRenderCase(surface) {
  const { window } = globalThis
  window.__STORE = stubStore(MANY, MANY_VISIBLE)
  const editor = {
    apiBase: "http://127.0.0.1:0/api",
    toast() {},
    getState: surface.getState,
    setState: surface.setState,
    subscribe: surface.subscribe,
    primarySelection: () => null,
  }
  const tab = surface.controlsTab(editor)
  window.document.body.append(tab.node)
  tab.update()
  await checkAsync("a render refused while a row held focus lands when focus leaves", async () => {
    const input = tab.node.querySelector(".de-opt-input")
    input.focus()
    tab.node.querySelector(".de-opt-filter").value = "zzzz"
    tab.update()
    assert.equal(tab.node.querySelector(".de-empty"), null, "the pane rebuilt under a focused field")
    input.blur()
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(tab.node.querySelector(".de-empty"), "the refused render was never paid")
  })
  tab.node.remove()
  delete window.__STORE
}

/**
 * An outside agent's options on the page (`src/annotations/options.ts`), a
 * different "options" from the rest of this file: the bar `propose_options`
 * puts beside an element.
 *
 * The claims: pointing at an option previews it and leaving puts the page
 * back exactly as it was; a click keeps it as ordinary edits on one undo step;
 * None, Escape and a newer proposal withdraw it; the keyboard reaches every
 * part; the bar sits beside the element, never over it, and is hidden with the
 * editor. Runs last, in a page of its own.
 */
async function agentOptionsCases() {
  console.log("\nAn agent's options on the page")
  const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))
  const dom = new JSDOM(
    `<!doctype html><html><head></head><body>
      <main id="app"><section class="card" id="card" style="padding: 10px; color: red !important">Plans</section><input id="field"></main>
    </body></html>`,
    { pretendToBeVisual: true, url: "http://localhost:3458/pricing" }
  )
  const { window } = dom
  window.document.elementsFromPoint = () => []
  /** Where the card is on screen; a case moves it. */
  let cardBox = { top: 200, bottom: 240, left: 40, right: 340 }
  window.Element.prototype.getBoundingClientRect = function box() {
    const at = this.id === "card" ? cardBox : { top: 0, bottom: 40, left: 0, right: 100 }
    return { ...at, x: at.left, y: at.top, width: at.right - at.left, height: at.bottom - at.top }
  }
  window.Element.prototype.scrollIntoView = function scrollIntoView() {}
  // jsdom lays nothing out: the bar measures as the real one does, 36px tall.
  Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", { get() { return this.classList.contains("de-agent-options") ? 36 : 0 } })
  Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", { get() { return this.classList.contains("de-agent-options") ? 280 : 0 } })
  Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true })
  globalThis.DOMMatrixReadOnly ??= class {
    constructor() {
      this.m41 = 0
      this.m42 = 0
    }
  }
  for (const key of [
    "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "SVGSVGElement", "Event",
    "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent", "FocusEvent", "requestAnimationFrame",
    "cancelAnimationFrame", "getComputedStyle", "localStorage",
  ]) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
  }
  window.__DEZZI_CONFIG__ = { apiBase: "/__dezzi", app: { url: "http://127.0.0.1:3000", name: "pricing" } }
  globalThis.__DEZZI_CONFIG__ = window.__DEZZI_CONFIG__
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })

  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export * from "./src/annotations/options"
        export { createContext } from "./src/core/context"
        export { getState, setState } from "./src/core/store"
        export { edits, resetJournalForTest } from "./src/annotations/journal"
        export { canUndo, undo, resetHistory } from "./src/core/history"
        export { optionsCss } from "./src/core/css/options"
      `,
      resolveDir: PACKAGE_DIR,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    logLevel: "silent",
  })
  const ui = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)

  const toasts = []
  const bridge = {
    store: { setActiveTool() {} },
    elementInfo: (element) => ({ tagName: element.tagName.toLowerCase(), componentName: "PriceCard", filePath: "/work/pricing/src/PriceCard.tsx", lineNumber: 4, columnNumber: 2, stack: [] }),
    async elementSourceAsync() {
      return null
    },
    async discoverFile() {
      return null
    },
    send() {},
    subscribe: () => () => {},
    toast(message) {
      toasts.push(message)
    },
  }
  window.__DEZZI_BRIDGE__ = bridge
  const context = ui.createContext(bridge, { overlay: null, toolbar: null, left: null, right: null })

  const card = () => window.document.getElementById("card")
  const bar = () => window.document.querySelector(".de-agent-options")
  const option = (index) => bar().querySelector(`[data-de-option="${index}"]`)
  const none = () => bar().querySelector(".de-agent-option--none")
  const key = (target, name) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }))
  const point = (target, type) => target.dispatchEvent(new window.Event(type, { bubbles: false }))

  const PROPOSAL = {
    kind: "propose",
    selector: "#card",
    change: "chg-1-abc",
    options: [
      { name: "Roomy", styles: { padding: "24px", gap: "16px" } },
      { name: "Compact", styles: { padding: "8px", color: "blue" } },
    ],
  }

  function reset() {
    ui.resetOptionsForTest()
    ui.resetJournalForTest()
    ui.resetHistory()
    ui.setState({ selection: [], chromeHidden: false, canvasView: false, interactive: false })
    card().setAttribute("style", "padding: 10px; color: red !important")
    cardBox = { top: 200, bottom: 240, left: 40, right: 340 }
    toasts.length = 0
    window.document.activeElement?.blur?.()
  }

  await checkAsync("a proposal is read only in a shape the bar can show", () => {
    assert.ok(ui.readProposal(PROPOSAL))
    assert.equal(ui.readProposal({ ...PROPOSAL, options: PROPOSAL.options.slice(0, 1) }), null)
    assert.equal(ui.readProposal({ ...PROPOSAL, options: [{ name: "X", styles: { "color;x": "red" } }, PROPOSAL.options[1]] }), null)
    assert.equal(ui.readProposal({ ...PROPOSAL, options: [{ name: "X", styles: { color: "red; top: 0" } }, PROPOSAL.options[1]] }), null)
    assert.equal(ui.readProposal({ ...PROPOSAL, selector: "" }), null)
  })

  await checkAsync("the bar is chrome on one line: the label, each option, a rule and None", async () => {
    reset()
    const events = []
    const listen = (event) => events.push(event.detail)
    window.addEventListener(ui.OPTIONS_EVENT, listen)
    const answer = ui.showOptions(context, PROPOSAL)
    const node = bar()
    assert.ok(node, "no bar")
    assert.ok(node.hasAttribute("data-dezzi"), "the bar is not chrome")
    assert.equal(node.getAttribute("role"), "toolbar")
    assert.deepEqual([...node.children].map((child) => child.textContent), ["Your agent’s options", "Roomy", "Compact", "", "None"])
    assert.equal(ui.getState().selection[0]?.element, card(), "the element the options are for is not selected")
    assert.equal(ui.pendingOptions("chg-1-abc"), 2)
    assert.deepEqual(events, [{ changeId: "chg-1-abc", count: 2 }])
    none().click()
    assert.deepEqual(await answer, { picked: null, edit: null, reason: "dismissed" })
    assert.deepEqual(events.at(-1), { changeId: "chg-1-abc", count: 0 })
    assert.equal(bar(), null)
    window.removeEventListener(ui.OPTIONS_EVENT, listen)
  })

  await checkAsync("it sits above the element, below it when there is no room above, and never over it", async () => {
    reset()
    void ui.showOptions(context, PROPOSAL)
    assert.equal(bar().style.top, `${200 - 36 - 8}px`)
    assert.equal(bar().style.left, "40px")
    ui.resetOptionsForTest()
    cardBox = { top: 20, bottom: 60, left: 1100, right: 1190 }
    void ui.showOptions(context, PROPOSAL)
    assert.equal(bar().style.top, `${60 + 8}px`, "no room above, and the bar did not drop below the element")
    assert.equal(bar().style.left, `${1200 - 280 - 8}px`, "the bar ran off the right edge")
    ui.resetOptionsForTest()
  })

  await checkAsync("pointing at an option previews it, and leaving puts back exactly what was there", async () => {
    reset()
    const answer = ui.showOptions(context, PROPOSAL)
    point(option(0), "pointerenter")
    assert.equal(card().style.getPropertyValue("padding"), "24px")
    assert.equal(card().style.getPropertyValue("gap"), "16px")
    assert.ok(option(0).hasAttribute("data-de-previewing"))
    point(option(0), "pointerleave")
    point(option(1), "pointerenter")
    assert.equal(card().style.getPropertyValue("padding"), "8px")
    assert.equal(card().style.getPropertyValue("gap"), "", "the first option's gap stayed under the second")
    assert.equal(card().style.getPropertyValue("color"), "blue", "an option did not preview over the page's own !important")
    point(option(1), "pointerleave")
    assert.equal(card().style.getPropertyValue("padding"), "10px")
    assert.equal(card().style.getPropertyValue("color"), "red")
    assert.equal(card().style.getPropertyPriority("color"), "important", "the page's own !important was lost")
    assert.equal(ui.edits().length, 0, "a preview became an edit")
    assert.equal(ui.canUndo(), false, "a preview took a place on the undo timeline")
    none().click()
    await answer
  })

  await checkAsync("a click keeps the option: one edit per property, on one undo step, and the answer lists them", async () => {
    reset()
    card().setAttribute("style", "padding: 10px")
    const answer = ui.showOptions(context, PROPOSAL)
    point(option(0), "pointerenter")
    option(0).click()
    const result = await answer
    assert.equal(result.picked, "Roomy")
    assert.equal(result.reason, null)
    assert.deepEqual(result.edit.map((change) => [change.property, change.to]), [["padding", "24px"], ["gap", "16px"]])
    assert.equal(result.edit[0].from, "10px", "the edit's from is the preview, not the page's own value")
    assert.deepEqual(ui.edits().map((edit) => [edit.property, edit.to]), [["padding", "24px"], ["gap", "16px"]])
    assert.equal(card().style.getPropertyValue("padding"), "24px")
    assert.equal(bar(), null)
    ui.undo()
    assert.equal(card().style.getPropertyValue("padding"), "10px", "one undo did not take the whole option back")
    assert.equal(ui.edits().length, 0)
    assert.equal(ui.canUndo(), false, "the option took more than one undo step")
  })

  await checkAsync("None withdraws the preview and records nothing", async () => {
    reset()
    const answer = ui.showOptions(context, PROPOSAL)
    point(option(1), "pointerenter")
    none().click()
    assert.deepEqual(await answer, { picked: null, edit: null, reason: "dismissed" })
    assert.equal(card().style.getPropertyValue("padding"), "10px")
    assert.equal(ui.edits().length, 0)
  })

  await checkAsync("newer options replace the bar, and the first proposal hears it was replaced", async () => {
    reset()
    const first = ui.showOptions(context, PROPOSAL)
    point(option(0), "pointerenter")
    const second = ui.showOptions(context, { ...PROPOSAL, change: null })
    assert.deepEqual(await first, { picked: null, edit: null, reason: "replaced" })
    assert.equal(window.document.querySelectorAll(".de-agent-options").length, 1)
    assert.equal(card().style.getPropertyValue("padding"), "10px", "the replaced bar left its preview behind")
    none().click()
    await second
  })

  await checkAsync("an element that is not on the page is said, and no bar shows", async () => {
    reset()
    const result = await ui.showOptions(context, { ...PROPOSAL, selector: "#nowhere" })
    assert.deepEqual(result, { picked: null, edit: null, reason: "not-found" })
    assert.match(toasts.at(-1), /not on this page/)
    assert.equal(bar(), null)
  })

  await checkAsync("the bar takes focus, arrows move and preview, Enter keeps", async () => {
    reset()
    const answer = ui.showOptions(context, PROPOSAL)
    assert.equal(window.document.activeElement, bar(), "the bar is not reachable from the keyboard at once")
    key(bar(), "ArrowRight")
    assert.equal(window.document.activeElement, option(0))
    assert.equal(card().style.getPropertyValue("padding"), "24px", "an arrow onto an option did not preview it")
    key(option(0), "ArrowRight")
    assert.equal(window.document.activeElement, option(1))
    assert.equal(card().style.getPropertyValue("padding"), "8px")
    key(option(1), "ArrowRight")
    assert.equal(window.document.activeElement, none())
    assert.equal(card().style.getPropertyValue("padding"), "10px", "None previews nothing")
    key(none(), "ArrowRight")
    assert.equal(window.document.activeElement, option(0), "the arrows do not wrap")
    key(option(0), "Enter")
    assert.equal((await answer).picked, "Roomy")
  })

  await checkAsync("Escape withdraws, and the editor's own Escape does not also run", async () => {
    reset()
    let heard = 0
    const listener = () => (heard += 1)
    window.addEventListener("keydown", listener)
    const answer = ui.showOptions(context, PROPOSAL)
    key(bar(), "ArrowRight")
    key(option(0), "Escape")
    window.removeEventListener("keydown", listener)
    assert.equal((await answer).reason, "dismissed")
    assert.equal(heard, 0, "the Escape reached the editor's keymap too")
    assert.equal(card().style.getPropertyValue("padding"), "10px")
  })

  await checkAsync("the bar never takes focus from a field the designer is typing in", async () => {
    reset()
    const field = window.document.getElementById("field")
    field.focus()
    void ui.showOptions(context, PROPOSAL)
    assert.equal(window.document.activeElement, field)
    ui.resetOptionsForTest()
  })

  await checkAsync("hiding the editor hides the bar and its preview; showing it brings the bar back", async () => {
    reset()
    const answer = ui.showOptions(context, PROPOSAL)
    point(option(0), "pointerenter")
    ui.setState({ chromeHidden: true })
    assert.equal(bar().hidden, true)
    assert.equal(card().style.getPropertyValue("padding"), "10px", "a preview stayed on a page the editor handed back")
    point(option(0), "pointerenter")
    assert.equal(card().style.getPropertyValue("padding"), "10px", "a hidden bar previewed")
    ui.setState({ chromeHidden: false })
    assert.equal(bar().hidden, false)
    ui.setState({ canvasView: true })
    assert.equal(bar().hidden, true, "the board opened over a bar that stayed up")
    ui.setState({ canvasView: false })
    none().click()
    await answer
    await settle()
  })

  await checkAsync("the stylesheet draws a floating card that fades in, and only fades under reduced motion", () => {
    const css = ui.optionsCss
    assert.match(css, /\.de-agent-options \{[^}]*position: fixed/)
    assert.match(css, /\.de-agent-options \{[^}]*animation: de-agent-options-arrive/)
    assert.match(css, /\.de-agent-options\[hidden\] \{ display: none; \}/)
    assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.de-agent-options \{ animation-name: de-agent-options-fade; \}/)
    assert.match(css, /\.de-agent-option:focus-visible \{ box-shadow: inset/)
  })
}

const inventory = await inventoryCases()
prototypeCases(inventory)
await sourceDefaultCases()
await writerCases()
await baselineCases()
const surface = await surfaceCases()
savedStylesCases(surface)
await controlsPaneCases(surface)
await owedRenderCase(surface)
await controlDefaultCases(surface)
await storeLoadCases()
await agentOptionsCases()

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
