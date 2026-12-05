/**
 * The Position section: alignment, position, rotation.
 *
 * Each is easy to get subtly wrong in ways nothing else notices, so this pins
 * the parts a refactor could quietly invert:
 *
 *  - alignment places the ELEMENT where CSS lets it (`align-self`, and
 *    `justify-self` in a grid) and writes the parent's `justify-content` only
 *    for a flex line's main axis — horizontal on a row, vertical on a column.
 *    Swapping those is invisible until you try it on a column, which is
 *    exactly the case nobody clicks;
 *  - a parent that is neither flex nor grid draws no row at all;
 *  - Arrange is not a row here: the keys and the canvas menu keep it;
 *  - there is no X and Y: only an absolute element gets a Position row, and
 *    it edits the two insets the element is anchored by;
 *  - rotation and flips write `rotate` and `scale` on the element, never
 *    `transform`, and the angle a transform already carries is counted.
 *
 * Usage: node designlayer/test/position-cases.mjs
 */

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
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

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" })
const { window } = dom
for (const key of [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "SVGElement",
  "SVGSVGElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

/*
 * JSDOM's own `getComputedStyle` does not carry the flexbox longhands this
 * section reads, so the four values the parent is judged by are served straight
 * off the fixture. The section only ever asks for these; anything else it
 * touched would show up here as `undefined` rather than as a silent pass.
 */
const layouts = new WeakMap()
// `rotate`, `scale` and `transform` are read through `getPropertyValue`, so the
// fixture serves them from the same object as the flex longhands.
const withProperties = (layout) => ({
  ...layout,
  getPropertyValue: (property) => layout[property] ?? "",
})
globalThis.getComputedStyle = (node) =>
  withProperties(
    layouts.get(node) ?? {
      display: "block",
      flexDirection: "row",
      justifyContent: "normal",
      alignItems: "normal",
    }
  )

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { positionSection } from "./src/panels/inspector/section-position"
      export { forgetSiblings, siblingLines, SIBLINGS_TIMEOUT_MS } from "./src/core/arrange"
      export { SHORTCUTS } from "./src/core/keymap"
      export { installTransform } from "./src/canvas/transform"
      export { createWriter } from "./src/core/writer"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const inspector = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

/* ---------- fixture ---------- */

const PAGE = "/app/page.tsx"
let scenes = 0

/**
 * One selected element inside one parent, plus the stubs the section reads it
 * through. `source` describes the JSX line the engine resolved the element to;
 * passing `source: null` is the "the engine could not place this node" case.
 */
function scene({
  parent: parentLayout = { display: "flex", flexDirection: "row" },
  line = 12,
  parentLine = 5,
  source = true,
  transforms = {},
  tag = "button",
} = {}) {
  inspector.forgetSiblings()
  window.document.body.replaceChildren()

  const parent = window.document.createElement("div")
  const element = tag === "svg"
    ? window.document.createElementNS("http://www.w3.org/2000/svg", "svg")
    : window.document.createElement(tag)
  parent.append(element)
  window.document.body.append(parent)
  layouts.set(parent, {
    display: "block",
    flexDirection: "row",
    justifyContent: "normal",
    alignItems: "normal",
    ...parentLayout,
  })
  layouts.set(element, { display: "block", ...transforms })

  const frame = (componentName, filePath, lineNumber) => ({
    componentName,
    filePath,
    lineNumber,
    columnNumber: 4,
  })
  const info = new Map([
    [
      element,
      {
        tagName: "button",
        ...frame("Card", PAGE, line),
        stack: [frame("Card", PAGE, line), frame("Page", PAGE, parentLine)],
      },
    ],
    [
      parent,
      {
        tagName: "div",
        ...frame("Page", PAGE, parentLine),
        stack: [frame("Page", PAGE, parentLine)],
      },
    ],
  ])

  const sent = []
  const listeners = new Set()
  const writes = []
  const moves = []
  let renders = 0

  const bridge = {
    elementInfo: (node) => (source ? info.get(node) ?? null : null),
    send: (message) => sent.push(message),
    subscribe: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  const context = {
    editor: { bridge },
    writer: {
      applyStyles: (selection, styles, summary) =>
        writes.push({ target: selection.element, styles, summary }),
      noteReorder: (selection, move) => moves.push({ target: selection.element, move }),
    },
    selection: {
      element,
      tagName: "button",
      componentName: "Card",
      source: source ? { filePath: PAGE, lineNumber: line, columnNumber: 4, componentName: "Card" } : null,
      // One key per scene: Rotation remembers the selection it last showed for.
      key: `card-${(scenes += 1)}`,
    },
    computed: getComputedStyle(element),
    invalidate: () => {
      renders += 1
    },
  }

  let node = inspector.positionSection(context)
  const api = {
    parent,
    element,
    sent,
    writes,
    moves,
    get renders() {
      return renders
    },
    render() {
      node = inspector.positionSection(context)
      return api
    },
    // By its accessible name: the icon strips label themselves, the plain
    // buttons name themselves in their own text.
    // A section with no row is not drawn at all, so every lookup allows a null node.
    button: (label) =>
      node?.querySelector(`[aria-label="${label}"]`) ??
      Array.from(node?.querySelectorAll("button") ?? []).find((button) => button.textContent === label) ??
      null,
    strip: (label) => node?.querySelector(`[role="toolbar"][aria-label="${label}"]`) ?? null,
    row: (id) => node?.querySelector(`[data-de-row="${id}"]`) ?? null,
    rotation: () => node?.querySelector('[data-de-field="position.rotation"]') ?? null,
    text: () => node?.textContent ?? "",
    node: () => node,
    press(label) {
      const button = api.button(label)
      assert.ok(button, `no control labelled ${label}`)
      button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
      return api
    },
    reply(lines) {
      for (const fn of [...listeners]) {
        fn({ type: "siblingsList", siblings: lines.map((lineNumber) => ({ lineNumber })) })
      }
      return api
    },
  }
  return api
}

const lastWrite = (view) => view.writes[view.writes.length - 1]
const lastSent = (view) => view.sent[view.sent.length - 1]

/* ---------- align ---------- */

console.log("\nAlign, on a row parent")

check("the six marks sit in one toolbar, as two groups of three", () => {
  const view = scene()
  const strip = view.strip("Align")
  assert.ok(strip, "there is no align toolbar")
  assert.equal(strip.querySelectorAll("button").length, 6)
  assert.deepEqual(
    Array.from(strip.querySelectorAll("button"), (node) => node.getAttribute("aria-label")),
    [
      "Align left",
      "Align horizontal centers",
      "Align right",
      "Align top",
      "Align vertical centers",
      "Align bottom",
    ]
  )
})

check("every mark is drawn, not typed, and all six are one size", () => {
  const view = scene()
  const buttons = Array.from(view.strip("Align").querySelectorAll("button"))
  assert.ok(buttons.length > 0, "the align strip drew no buttons")
  for (const button of buttons) {
    // 16, the ramp's `control` rung — these sit in 24px tool buttons beside the
    // toolbar's own marks. It used to be 14, which is not on the ramp at all.
    assert.equal(button.querySelector("svg")?.getAttribute("width"), "16")
    assert.equal(button.textContent, "", `${button.getAttribute("aria-label")} carries a text mark`)
  }
  // Read off each other as well as off the number: the point of the strip is
  // that the six marks are the same size, whatever that size is.
  const sizes = new Set(buttons.map((b) => b.querySelector("svg")?.getAttribute("width")))
  assert.equal(sizes.size, 1, `the align strip draws ${sizes.size} different sizes`)
})

/*
 * "Align top" on one child wrote the parent's align-items and moved every
 * sibling. CSS has align-self for the cross axis, so the child places itself;
 * only the main axis, where a flex run has no per-child place, stays the
 * parent's justify-content.
 */
check("Align top on one child of a flex row writes align-self on the child and nothing on the parent", () => {
  for (const [label, value] of [
    ["Align top", "flex-start"],
    ["Align vertical centers", "center"],
    ["Align bottom", "flex-end"],
  ]) {
    const view = scene().press(label)
    assert.equal(view.writes.length, 1, `${label} wrote more than once`)
    assert.equal(lastWrite(view).target, view.element, `${label} did not land on the child`)
    assert.deepEqual(lastWrite(view).styles, [{ property: "align-self", value }], label)
  }
})

check("Align left on one child writes the parent's justify-content", () => {
  for (const [label, value] of [
    ["Align left", "flex-start"],
    ["Align horizontal centers", "center"],
    ["Align right", "flex-end"],
  ]) {
    const view = scene().press(label)
    assert.equal(lastWrite(view).target, view.parent, `${label} did not land on the parent`)
    assert.deepEqual(lastWrite(view).styles, [{ property: "justify-content", value }], label)
  }
})

check("the pressed marks read the child's align-self, else the parent's align-items", () => {
  const view = scene({ parent: { display: "flex", flexDirection: "row", justifyContent: "center" } })
  assert.equal(view.button("Align horizontal centers").getAttribute("aria-pressed"), "true")
  assert.equal(view.button("Align left").getAttribute("aria-pressed"), "false")
  assert.equal(view.button("Align right").getAttribute("aria-pressed"), "false")
  // `normal` is what an untouched flex container computes to, and it
  // stretches its items, as Layout's H Fill says: the vertical triple presses
  // none, since pressing Align top would change the layout.
  for (const label of ["Align top", "Align vertical centers", "Align bottom"]) {
    assert.equal(view.button(label).getAttribute("aria-pressed"), "false", `normal pressed ${label}`)
  }
  const top = scene({ parent: { display: "flex", flexDirection: "row", alignItems: "flex-start" } })
  assert.equal(top.button("Align top").getAttribute("aria-pressed"), "true", "the parent's align-items lost")
  const own = scene({ parent: { display: "flex", alignItems: "flex-start" }, transforms: { alignSelf: "flex-end" } })
  assert.equal(own.button("Align bottom").getAttribute("aria-pressed"), "true", "the child's own align-self lost")
  assert.equal(own.button("Align top").getAttribute("aria-pressed"), "false")
  const stretched = scene({ parent: { display: "flex", alignItems: "flex-start" }, transforms: { alignSelf: "stretch" } })
  for (const label of ["Align top", "Align vertical centers", "Align bottom"]) {
    assert.equal(stretched.button(label).getAttribute("aria-pressed"), "false", `stretch pressed ${label}`)
  }
})

console.log("\nAlign, on a column parent")

check("the axes swap: left and right align the child, top and bottom move the run", () => {
  for (const [label, property, value, onChild] of [
    ["Align left", "align-self", "flex-start", true],
    ["Align right", "align-self", "flex-end", true],
    ["Align top", "justify-content", "flex-start", false],
    ["Align bottom", "justify-content", "flex-end", false],
  ]) {
    const view = scene({ parent: { display: "flex", flexDirection: "column" } }).press(label)
    assert.deepEqual(lastWrite(view).styles, [{ property, value }], label)
    assert.equal(lastWrite(view).target, onChild ? view.element : view.parent, label)
  }
})

check("a column parent reads its pressed state off align-items for horizontal", () => {
  const view = scene({ parent: { display: "flex", flexDirection: "column", alignItems: "center" } })
  assert.equal(view.button("Align horizontal centers").getAttribute("aria-pressed"), "true")
})

console.log("\nAlign, in a grid")

check("a child of a grid writes justify-self and align-self on itself", () => {
  const grid = { display: "grid", justifyItems: "normal", alignItems: "normal" }
  const across = scene({ parent: grid }).press("Align horizontal centers")
  assert.equal(lastWrite(across).target, across.element)
  assert.deepEqual(lastWrite(across).styles, [{ property: "justify-self", value: "center" }])
  const down = scene({ parent: grid }).press("Align bottom")
  assert.equal(lastWrite(down).target, down.element)
  assert.deepEqual(lastWrite(down).styles, [{ property: "align-self", value: "end" }])
  assert.equal(scene({ parent: { display: "inline-grid" } }).strip("Align") !== null, true, "inline-grid draws no row")
})

check("a grid child reads its own place, else the grid's items, and a stretch presses none", () => {
  const centred = scene({ parent: { display: "grid", justifyItems: "center", alignItems: "normal" } })
  assert.equal(centred.button("Align horizontal centers").getAttribute("aria-pressed"), "true")
  for (const label of ["Align top", "Align vertical centers", "Align bottom"]) {
    assert.equal(centred.button(label).getAttribute("aria-pressed"), "false", `a stretching grid pressed ${label}`)
  }
  const own = scene({ parent: { display: "grid" }, transforms: { justifySelf: "end", alignSelf: "start" } })
  assert.equal(own.button("Align right").getAttribute("aria-pressed"), "true")
  assert.equal(own.button("Align top").getAttribute("aria-pressed"), "true")
  assert.equal(own.strip("Align").getAttribute("aria-description"), "Aligns this element in its grid cell.")
})

console.log("\nAlign, with nothing to align in")

check("a block parent draws no Alignment row and no Make parent auto layout", () => {
  const view = scene({ parent: { display: "block" } })
  assert.equal(view.row("position.align"), null)
  assert.equal(view.strip("Align"), null)
  assert.equal(view.button("Make parent auto layout"), null)
  assert.equal(view.button("Align top"), null, "a disabled align button is still drawn")
  assert.doesNotMatch(view.text(), /is not a flex container/)
})

// "Make parent auto layout" left with the dead row; the parent is one key away.
check("the parent still takes auto layout from the keys: ⇧Enter, then ⇧A", () => {
  const command = (name) => inspector.SHORTCUTS.find((entry) => entry.command === name)
  assert.ok(command("select.parent"), "no key selects the parent")
  assert.match(command("select.parent").figma, /⇧Enter/)
  assert.deepEqual(command("layout.auto.add").chord, { key: "a", shift: true })
})

check("an absolute child of a flex parent draws no Alignment row", () => {
  for (const position of ["absolute", "fixed"]) {
    const view = scene({ transforms: { position } })
    assert.equal(view.row("position.align"), null, `a ${position} child drew an Alignment row`)
  }
  assert.ok(scene({ transforms: { position: "relative" } }).row("position.align"), "a relative child lost its row")
})

check("the row says which triple moves every child in its tooltips, not in a sentence", () => {
  const view = scene()
  const detail = "Top, middle and bottom align this element; left, center and right move every child of <div>."
  assert.doesNotMatch(view.text(), /move every child/)
  assert.equal(view.node().querySelector(".de-hint"), null)
  assert.equal(view.strip("Align").getAttribute("aria-description"), detail)
  assert.equal(view.button("Align left").getAttribute("data-de-tip"), `Align left. ${detail}`)
  // The name stays the name: the description is extra, not a replacement.
  assert.equal(view.button("Align left").getAttribute("aria-label"), "Align left")
  const column = scene({ parent: { display: "flex", flexDirection: "column" } })
  assert.equal(
    column.strip("Align").getAttribute("aria-description"),
    "Left, center and right align this element; top, middle and bottom move every child of <div>."
  )
})

check("the six marks are one captioned row on the panel grid", () => {
  const row = scene().strip("Align")
  assert.ok(row.classList.contains("de-prow"), "the align toolbar is not a property row")
  assert.equal(row.querySelector(".de-prow-caption").textContent, "Alignment")
  assert.equal(row.querySelectorAll(".de-prow-cell .de-agroup").length, 2)
})

/* ---------- distribute ---------- */

console.log("\nDistribute")

check("one element selected offers no distribute: Layout's gap Auto owns spacing", () => {
  assert.equal(scene().button("Distribute horizontally"), null)
  assert.equal(scene({ parent: { display: "flex", flexDirection: "column" } }).button("Distribute vertically"), null)
})

/* ---------- arrange ---------- */

console.log("\nArrange")

/*
 * Arrange left the panel: it is not a Figma panel row and has no CSS of its
 * own. The four moves stay on the keys and in the canvas menu
 * (`context-menu-cases.mjs` presses them there), so nothing became unreachable.
 */
check("the Position section has no Arrange row, and the keys still reach the four moves", () => {
  const view = scene().reply([8, 10, 12, 14, 16]).render()
  assert.equal(view.row("position.arrange"), null, "the Arrange row is still drawn")
  assert.equal(view.strip("Arrange"), null)
  for (const label of ["Bring to front", "Bring forward", "Send backward", "Send to back"]) {
    assert.equal(view.button(label), null, `${label} is still a panel button`)
  }
  // Nothing asks for siblings any more: the panel has no move to enable.
  assert.deepEqual(view.sent, [])
  const keyed = inspector.SHORTCUTS.filter((entry) => entry.command.startsWith("arrange."))
  assert.deepEqual(
    keyed.map((entry) => entry.command),
    ["arrange.front", "arrange.forward", "arrange.backward", "arrange.back"]
  )
  assert.ok(keyed.every((entry) => entry.chord?.code?.startsWith("Bracket")), "an arrange move lost its key")
})

/* ---------- position ---------- */

console.log("\nSibling questions on the wire")

/*
 * The vendor server answers `getSiblings` in order with no correlation id, so
 * these drive `siblingLines` straight against a bare bridge: one reply at a
 * time, in the order the cases choose. Timers are stubbed so a lost reply can
 * expire without the suite waiting two seconds.
 */
function wire() {
  inspector.forgetSiblings()
  const sent = []
  const listeners = new Set()
  const bridge = {
    elementInfo: () => null,
    send: (message) => sent.push(message),
    subscribe: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  return {
    bridge,
    sent,
    reply(lines) {
      for (const fn of [...listeners]) {
        fn({ type: "siblingsList", siblings: lines.map((lineNumber) => ({ lineNumber })) })
      }
    },
  }
}

function withTimers(fn) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  const timers = new Map()
  let next = 0
  globalThis.setTimeout = (callback, ms) => {
    next += 1
    timers.set(next, { callback, ms })
    return next
  }
  globalThis.clearTimeout = (id) => timers.delete(id)
  const elapse = () => {
    for (const [id, timer] of [...timers]) {
      timers.delete(id)
      timer.callback()
    }
  }
  try {
    fn({ timers, elapse })
  } finally {
    Object.assign(globalThis, real)
    inspector.forgetSiblings()
  }
}

const REF_A = { filePath: PAGE, fromLine: 12, parentPath: PAGE, parentLine: 5 }
const REF_B = { filePath: "/app/other.tsx", fromLine: 30, parentPath: "/app/other.tsx", parentLine: 20 }

check("a lost reply clears after the timeout, and the next question is sent and answered", () => {
  withTimers(({ timers, elapse }) => {
    const { bridge, sent, reply } = wire()
    let lostCalled = 0
    assert.equal(inspector.siblingLines(bridge, REF_A, () => (lostCalled += 1)), null)
    assert.equal(sent.length, 1)
    assert.ok(
      [...timers.values()].some((timer) => timer.ms === (inspector.SIBLINGS_TIMEOUT_MS ?? 2000)),
      "no timeout was armed for the question"
    )
    elapse()
    assert.equal(lostCalled, 0, "a lost question called its waiter")
    let ready = 0
    assert.equal(inspector.siblingLines(bridge, REF_B, () => (ready += 1)), null)
    assert.equal(sent.length, 2, "the question after a lost reply was never sent")
    assert.deepEqual(sent[1], { type: "getSiblings", filePath: "/app/other.tsx", parentLine: 20 })
    reply([28, 30])
    assert.equal(ready, 1)
    assert.deepEqual(inspector.siblingLines(bridge, REF_B, () => {}), [28, 30])
  })
})

check("forgetting the memo mid-flight calls no waiter, and the parent is asked again from scratch", () => {
  withTimers(({ timers }) => {
    const { bridge, sent } = wire()
    let called = 0
    assert.equal(inspector.siblingLines(bridge, REF_A, () => (called += 1)), null)
    inspector.forgetSiblings()
    assert.equal(called, 0, "forgetting an asked parent called its waiter")
    assert.equal(timers.size, 0, "the forgotten question's timeout is still armed")
    const again = wire()
    assert.equal(inspector.siblingLines(again.bridge, REF_A, () => {}), null)
    assert.equal(sent.length, 1, "the forgotten bridge was asked again")
    assert.deepEqual(again.sent, [{ type: "getSiblings", filePath: PAGE, parentLine: 5 }])
  })
})

check("a second parent asked during the first's flight is answered after the first reply", () => {
  const { bridge, sent, reply } = wire()
  let readyA = 0
  let readyB = 0
  inspector.siblingLines(bridge, REF_A, () => (readyA += 1))
  assert.equal(inspector.siblingLines(bridge, REF_B, () => (readyB += 1)), null)
  assert.equal(sent.length, 1, "two questions were on the wire at once")
  reply([10, 12])
  assert.equal(readyA, 1)
  assert.deepEqual(inspector.siblingLines(bridge, REF_A, () => {}), [10, 12])
  assert.equal(sent.length, 2, "the queued question was not sent after the first reply")
  reply([30, 32])
  assert.equal(readyB, 1, "the second caller's onReady never fired")
  assert.deepEqual(inspector.siblingLines(bridge, REF_B, () => {}), [30, 32])
  inspector.forgetSiblings()
})

check("a foreign non-empty reply is not cached under the asking parent", () => {
  const { bridge, reply } = wire()
  let ready = 0
  inspector.siblingLines(bridge, REF_A, () => (ready += 1))
  reply([40, 41]) // the layers panel's answer about some other parent
  assert.equal(ready, 0)
  assert.equal(inspector.siblingLines(bridge, REF_A, () => {}), null, "another parent's list was cached")
  reply([10, 12, 14])
  assert.equal(ready, 1)
  assert.deepEqual(inspector.siblingLines(bridge, REF_A, () => {}), [10, 12, 14])
  inspector.forgetSiblings()
})

check("two callers on one parent both hear the answer, from one request", () => {
  const { bridge, sent, reply } = wire()
  let first = 0
  let second = 0
  const shared = () => (first += 1)
  inspector.siblingLines(bridge, REF_A, shared)
  inspector.siblingLines(bridge, REF_A, shared) // a re-render with the same callback
  inspector.siblingLines(bridge, { ...REF_A, fromLine: 14 }, () => (second += 1))
  assert.equal(sent.length, 1)
  reply([12, 14])
  assert.equal(first, 1, "the shared callback ran twice, or not at all")
  assert.equal(second, 1, "the second caller was dropped")
  inspector.forgetSiblings()
})

console.log("\nPosition")

/*
 * X and Y were a readout of the viewport box: no property behind them on an
 * element in normal flow, and a new number on every scroll. Only an absolutely
 * positioned element has a place of its own, and the row edits exactly that.
 */
check("a static paragraph in a block parent gets no Position section", () => {
  for (const position of ["static", "relative", "sticky", "fixed"]) {
    const view = scene({ tag: "p", parent: { display: "block" }, transforms: { position } })
    assert.equal(view.node(), null, `a ${position} paragraph drew a Position section`)
  }
})

const badge = (inline = {}, computed = {}) => {
  const view = scene({
    tag: "span",
    parent: { display: "block" },
    transforms: { position: "absolute", top: "-8px", right: "-8px", left: "300px", bottom: "40px", ...computed },
  })
  Object.assign(view.element.style, inline)
  return view.render()
}
const offsetLetters = (view) =>
  Array.from(view.row("position.offsets").querySelectorAll(".de-field-label"), (node) => node.textContent)

check("an absolute badge with right and top inline shows R and T", () => {
  const view = badge({ right: "-8px", top: "-8px" })
  const row = view.row("position.offsets")
  assert.ok(row, "there is no Position row")
  assert.equal(row.querySelector(".de-prow-caption").textContent, "Position")
  assert.deepEqual(offsetLetters(view), ["R", "T"])
  assert.equal(view.node().querySelector('[data-de-field="position.right"]').value, "-8")
  assert.equal(view.node().querySelector('[data-de-field="position.top"]').value, "-8")
  assert.equal(view.node().querySelector('[data-de-field="position.right"]').getAttribute("aria-label"), "Right offset")
  assert.equal(view.row("position.xy"), null, "the X/Y readout is still drawn")
  // A utility class anchors the same way as an inline value.
  const classed = badge()
  classed.element.className = "absolute -right-2 bottom-4"
  assert.deepEqual(offsetLetters(classed.render()), ["R", "B"])
  // Both sides set (an inset-0 overlay): left and top.
  const overlay = badge()
  overlay.element.className = "inset-0"
  assert.deepEqual(offsetLetters(overlay.render()), ["L", "T"])
  // Tailwind v4's inset shadows and rings are not insets.
  const shadowed = badge({ right: "-8px", top: "-8px" })
  shadowed.element.className = "inset-shadow-sm inset-ring-2"
  assert.deepEqual(offsetLetters(shadowed.render()), ["R", "T"], "inset-shadow-* anchored a side")
})

check("with the rulers on, no Position number is a window coordinate the rulers would contradict", () => {
  // The rulers read page coordinates (0 at the page's top-left, after the
  // panel, the ruler and the scroll); a window coordinate beside them gave two
  // answers to one question ("X 60" beside a band at 40). The tab shows none:
  // an element in flow has no X and Y, and an absolute one edits its own CSS
  // offsets, which no inset or scroll changes.
  const root = window.document.documentElement
  root.style.setProperty("--de-left", "260px")
  root.style.setProperty("--de-top", "20px")
  Object.defineProperty(window, "scrollY", { configurable: true, value: 500 })
  const client = { x: 300, y: 100, left: 300, top: 100, right: 344, bottom: 120, width: 44, height: 20 }
  try {
    const inFlow = scene({ parent: { display: "flex", flexDirection: "row" } })
    inFlow.element.getBoundingClientRect = () => client
    inFlow.render()
    assert.equal(inFlow.row("position.xy"), null, "an element in a flex row reads X and Y")
    assert.equal(inFlow.node().querySelector('[data-de-field^="position.x"], [data-de-field^="position.y"]'), null)

    const view = badge({ left: "12px", top: "4px" }, { left: "12px", top: "4px", right: "auto", bottom: "auto" })
    view.element.getBoundingClientRect = () => client
    view.render()
    assert.deepEqual(offsetLetters(view), ["L", "T"])
    const values = [...view.node().querySelectorAll("input")].map((input) => input.value)
    assert.deepEqual(values.slice(0, 2), ["12", "4"], `the offsets are not the element's CSS: ${values}`)
    for (const coordinate of ["300", "100", "40", "600", "580"]) {
      assert.equal(values.includes(coordinate), false, `a field reads ${coordinate}, a window or page coordinate`)
    }
  } finally {
    root.style.removeProperty("--de-left")
    root.style.removeProperty("--de-top")
    delete window.scrollY
  }
})

check("with nothing authored the nearer edges are chosen", () => {
  const view = badge()
  // A positioned parent holds it; one the window holds is the next case.
  layouts.get(view.parent).position = "relative"
  const box = { offsetLeft: 300, offsetTop: 10, offsetWidth: 44, offsetHeight: 20 }
  for (const [key, value] of Object.entries(box)) Object.defineProperty(view.element, key, { configurable: true, value })
  Object.defineProperty(view.element, "offsetParent", { configurable: true, value: view.parent })
  Object.defineProperty(view.parent, "clientWidth", { configurable: true, value: 360 })
  Object.defineProperty(view.parent, "clientHeight", { configurable: true, value: 200 })
  assert.deepEqual(offsetLetters(view.render()), ["R", "T"])
  Object.defineProperty(view.element, "offsetLeft", { configurable: true, value: 20 })
  Object.defineProperty(view.element, "offsetTop", { configurable: true, value: 170 })
  assert.deepEqual(offsetLetters(view.render()), ["L", "B"])
})

/*
 * No ancestor holds this badge, so it is laid out against the window, and
 * the root's padding is the editor's insets. Its used offsets at its static
 * position counted the rulers ("L 60" where the page's own left is 40), and
 * its far edges were the editor window's: the row picked R and B against a
 * short body. The values are what Chrome reported with the rulers on.
 */
check("a badge the window holds shows L and T, with the page's own numbers whether the rulers are on or off", () => {
  const root = window.document.documentElement
  const show = (insets, used) => {
    for (const [name, value] of Object.entries(insets)) root.style.setProperty(name, value)
    const view = badge({}, used)
    const box = { offsetLeft: 1170, offsetTop: 700, offsetWidth: 50, offsetHeight: 24 }
    for (const [key, value] of Object.entries(box)) Object.defineProperty(view.element, key, { configurable: true, value })
    Object.defineProperty(view.element, "offsetParent", { configurable: true, value: window.document.body })
    Object.defineProperty(window.document.body, "clientWidth", { configurable: true, value: 1240 })
    Object.defineProperty(window.document.body, "clientHeight", { configurable: true, value: 120 })
    view.render()
    return view
  }
  try {
    const on = show({ "--de-left": "20px", "--de-top": "20px" }, { left: "60px", top: "110px", right: "1170px", bottom: "666px" })
    assert.deepEqual(offsetLetters(on), ["L", "T"], "the row took a side measured from the editor window's edge")
    assert.deepEqual([...on.row("position.offsets").querySelectorAll("input")].map((input) => input.value), ["40", "90"])
    const off = show({ "--de-left": "0px", "--de-top": "0px" }, { left: "40px", top: "90px", right: "1190px", bottom: "686px" })
    assert.deepEqual([...off.row("position.offsets").querySelectorAll("input")].map((input) => input.value), ["40", "90"])
    // A typed value is the page's own number, written as typed.
    root.style.setProperty("--de-left", "20px")
    const typed = show({ "--de-top": "20px" }, { left: "60px", top: "110px", right: "1170px", bottom: "666px" })
    const input = typed.node().querySelector('[data-de-field="position.left"]')
    input.value = "52"
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    assert.deepEqual(lastWrite(typed).styles, [{ property: "left", value: "52px" }])
  } finally {
    root.style.removeProperty("--de-left")
    root.style.removeProperty("--de-top")
    delete window.document.body.clientWidth
    delete window.document.body.clientHeight
  }
})

/*
 * A stylesheet rule is in neither the inline value nor the class list, so a
 * badge a stylesheet pins by its right side read as its nearer edge. The
 * computed style map answers `auto` for a side no rule sets, wherever the rule
 * lives, and Chrome has one. jsdom has none, so the cases above read the
 * fallback (the inline value, the utility classes); this one hands the element
 * the map Chrome would.
 */
check("a badge a stylesheet pins by right and top shows R and T, read off the computed style map", () => {
  const view = badge()
  const box = { offsetLeft: 20, offsetTop: 10, offsetWidth: 44, offsetHeight: 20 }
  for (const [key, value] of Object.entries(box)) Object.defineProperty(view.element, key, { configurable: true, value })
  Object.defineProperty(view.element, "offsetParent", { configurable: true, value: view.parent })
  Object.defineProperty(view.parent, "clientWidth", { configurable: true, value: 360 })
  Object.defineProperty(view.parent, "clientHeight", { configurable: true, value: 200 })
  // Without a map the rule's sides are not seen, and the nearer edges decide.
  assert.deepEqual(offsetLetters(view.render()), ["L", "T"])
  const rule = { right: "-8px", top: "-8px" }
  view.element.computedStyleMap = () => ({ get: (side) => ({ toString: () => rule[side] ?? "auto" }) })
  assert.deepEqual(offsetLetters(view.render()), ["R", "T"])
  assert.equal(view.node().querySelector('[data-de-field="position.right"]').value, "-8")
})

/*
 * The canvas's own drag, then the row. The move went into a translate, which
 * the row does not read, so the box sat elsewhere and the row still said
 * `L 40  T 40`. Read through jsdom's own computed style, which carries the
 * inline values a write leaves, as a browser's does.
 */
check("after a canvas drag the row shows the moved offsets", () => {
  const fixtureStyle = globalThis.getComputedStyle
  globalThis.getComputedStyle = (node, pseudo) => window.getComputedStyle(node, pseudo)
  // Enough of a matrix to read the translate the drag's preview leaves.
  globalThis.DOMMatrixReadOnly ??= class {
    constructor(source = "") {
      const found = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(source)
      this.m41 = found ? Number(found[1]) : 0
      this.m42 = found ? Number(found[2]) : 0
    }
  }
  try {
    window.document.body.replaceChildren()
    const card = window.document.createElement("div")
    card.setAttribute("style", "position: relative")
    const box = window.document.createElement("span")
    box.setAttribute("style", "position: absolute; left: 40px; top: 40px")
    card.append(box)
    window.document.body.append(card)
    const selection = { element: box, tagName: "span", componentName: "Card", source: null, key: `card-${(scenes += 1)}` }
    inspector.installTransform({ getState: () => ({ tool: "move", selection: [selection] }), refresh() {} }, inspector.createWriter())
    const fire = (type, x, buttons) =>
      box.dispatchEvent(
        new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: x / 2 })
      )
    fire("pointerdown", 0, 1)
    fire("pointermove", 24, 1)
    fire("pointerup", 24, 0)
    const node = inspector.positionSection({
      editor: { bridge: { elementInfo: () => null, send() {}, subscribe: () => () => {} } },
      writer: { applyStyles() {} },
      selection,
      computed: getComputedStyle(box),
      invalidate() {},
    })
    const row = node?.querySelector('[data-de-row="position.offsets"]')
    assert.ok(row, "there is no Position row")
    assert.deepEqual(Array.from(row.querySelectorAll(".de-field-label"), (label) => label.textContent), ["L", "T"])
    assert.deepEqual(Array.from(row.querySelectorAll("input"), (input) => input.value), ["64", "52"], "the row still reads where the box was")
    assert.equal(box.style.transform, "")
  } finally {
    globalThis.getComputedStyle = fixtureStyle
  }
})

check("typing 12 in R writes right: 12px and nothing else", () => {
  const view = badge({ right: "-8px", top: "-8px" })
  const input = view.node().querySelector('[data-de-field="position.right"]')
  input.value = "12"
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  assert.equal(view.writes.length, 1)
  assert.equal(lastWrite(view).target, view.element)
  assert.deepEqual(lastWrite(view).styles, [{ property: "right", value: "12px" }])
  assert.equal(lastWrite(view).summary, "Set right offset")
  // Negative values are allowed: a badge hangs off its card's corner.
  input.value = "-6"
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  assert.deepEqual(lastWrite(view).styles, [{ property: "right", value: "-6px" }])
})

check("a plain div has no Rotation row; a rotated div and an <svg> do", () => {
  const plain = scene({ tag: "div" })
  assert.equal(plain.row("position.rotation"), null, "a plain box drew Rotation")
  assert.ok(scene({ tag: "div", transforms: { rotate: "45deg" } }).row("position.rotation"))
  assert.ok(scene({ tag: "div", transforms: { scale: "-1 1" } }).row("position.rotation"), "a mirrored box lost Rotation")
  assert.ok(scene({ tag: "svg" }).row("position.rotation"), "a vector lost Rotation")
  assert.ok(scene({ tag: "img" }).row("position.rotation"), "an image lost Rotation")
})

check("a box set back to 0° keeps its Rotation row until the selection changes", () => {
  const view = scene({ tag: "div", transforms: { rotate: "45deg" } })
  layouts.get(view.element).rotate = "0deg"
  assert.ok(view.render().row("position.rotation"), "the row vanished under the field that levelled it")
  scene({ tag: "div" })
  assert.equal(view.render().row("position.rotation"), null, "the row outlived a new selection")
})

check("the rows come in Figma's order", () => {
  const captions = (view) => Array.from(view.node().querySelectorAll(".de-prow-caption"), (node) => node.textContent)
  assert.deepEqual(captions(scene({ tag: "img" })), ["Alignment", "Rotation"])
  assert.deepEqual(captions(scene({ tag: "img", transforms: { position: "absolute" } })), ["Position", "Rotation"])
})

/* ---------- rotation ---------- */

// An image always has the row, so these read the row itself, not its gate.
const turnable = (options = {}) => scene({ tag: "img", ...options })

console.log("\nRotation")

const type = (view, value, key = "Enter", extra = {}) => {
  const input = view.rotation()
  input.value = value
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, ...extra }))
  return view
}

check("an angle field with the angle mark, then rotate and the two flips", () => {
  const view = turnable()
  const row = view.row("position.rotation")
  assert.ok(row, "there is no Rotation row")
  assert.equal(row.querySelector(".de-prow-caption").textContent, "Rotation")
  const field = view.rotation()
  assert.equal(field.value, "0")
  assert.equal(field.getAttribute("aria-label"), "Rotation")
  assert.ok(field.closest(".de-field").querySelector(".de-field-label svg"), "the prefix is not a drawn mark")
  assert.equal(field.closest(".de-field").querySelector(".de-field-suffix").textContent, "°")
  const group = row.querySelector('[aria-label="Rotate and flip"]')
  assert.deepEqual(
    Array.from(group.querySelectorAll("button"), (node) => node.getAttribute("aria-label")),
    ["Rotate 90° right", "Flip horizontal", "Flip vertical"]
  )
})

check("the angle is read off computed rotate, in any unit", () => {
  assert.equal(turnable({ transforms: { rotate: "45deg" } }).rotation().value, "45")
  assert.equal(turnable({ transforms: { rotate: "0.25turn" } }).rotation().value, "90")
  assert.equal(turnable({ transforms: { rotate: "z 30deg" } }).rotation().value, "30")
  assert.equal(turnable({ transforms: { rotate: "none" } }).rotation().value, "0")
})

check("a transform's rotation is counted, and a commit writes only rotate's share", () => {
  const view = turnable({ transforms: { transform: "matrix(0, 1, -1, 0, 0, 0)" } })
  assert.equal(view.rotation().value, "90")
  type(view, "30")
  assert.deepEqual(lastWrite(view).styles, [{ property: "rotate", value: "-60deg" }])
})

check("Enter writes rotate on the element, never transform", () => {
  const view = type(turnable(), "30")
  assert.equal(lastWrite(view).target, view.element)
  assert.deepEqual(lastWrite(view).styles, [{ property: "rotate", value: "30deg" }])
  assert.equal(lastWrite(view).summary, "Rotate")
  assert.ok(view.renders >= 1, "the panel was not asked to re-render")
})

check("the field takes arrows, Shift steps and math", () => {
  assert.deepEqual(lastWrite(type(turnable(), "0", "ArrowUp")).styles, [{ property: "rotate", value: "1deg" }])
  assert.deepEqual(
    lastWrite(type(turnable(), "0", "ArrowDown", { shiftKey: true })).styles,
    [{ property: "rotate", value: "-10deg" }]
  )
  assert.deepEqual(lastWrite(type(turnable(), "10*3")).styles, [{ property: "rotate", value: "30deg" }])
})

/*
 * Refused text snapped back with no sign, so people read it as the panel
 * ignoring them. It shakes once now: on Enter or blur with text the field
 * cannot read, never on Escape, never for reduced motion.
 */
check("refused text shakes the field once; Escape and reduced motion do not", () => {
  const view = turnable()
  const input = view.rotation()
  const field = input.closest(".de-field")
  input.value = "abc"
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  assert.equal(input.value, "0", "the old value did not come back")
  assert.equal(field.hasAttribute("data-de-rejected"), true, "a refused value did not shake the field")
  // An animationend from something inside the field is not the shake's own.
  input.dispatchEvent(new window.Event("animationend", { bubbles: true }))
  assert.equal(field.hasAttribute("data-de-rejected"), true, "a child's animation ended the shake")
  field.dispatchEvent(new window.Event("animationend", { bubbles: true }))
  assert.equal(field.hasAttribute("data-de-rejected"), false, "the shake did not clear when it ended")

  // Leaving the field with text it cannot read refuses it as Enter does. Blur
  // only counts on a field in the page, so put it there.
  if (!field.isConnected) window.document.body.append(field)
  input.value = "abc"
  input.dispatchEvent(new window.Event("blur"))
  assert.equal(input.value, "0", "blur kept the refused text")
  assert.equal(field.hasAttribute("data-de-rejected"), true, "a refused value on blur did not shake the field")
  field.dispatchEvent(new window.Event("animationend", { bubbles: true }))

  input.value = "abc"
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  assert.equal(input.value, "0")
  assert.equal(field.hasAttribute("data-de-rejected"), false, "Escape shook the field")

  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  assert.equal(field.hasAttribute("data-de-rejected"), false, "an unchanged Enter shook the field")

  window.matchMedia = (query) => ({ matches: query.includes("reduce") })
  try {
    input.value = "abc"
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    assert.equal(input.value, "0")
    assert.equal(field.hasAttribute("data-de-rejected"), false, "the field shook under reduced motion")
  } finally {
    delete window.matchMedia
  }
})

check("the shake moves only transform and plays once", () => {
  const css = readFileSync(new URL("../src/core/css/panels.ts", import.meta.url), "utf8")
  const frames = /@keyframes de-field-reject \{([^]*?)\n\}/.exec(css)
  assert.ok(frames, "the shake keyframes are gone")
  const properties = [...frames[1].matchAll(/([a-z-]+)\s*:/g)].map((found) => found[1])
  assert.deepEqual([...new Set(properties)], ["transform"], "the shake animates more than transform")
  const rule = /\.de-field\[data-de-rejected\][^{]*\{ animation: ([^;]+); \}/.exec(css)
  assert.ok(rule, "the shake rule is gone")
  assert.doesNotMatch(rule[1], /infinite|\b\d+\s*$/, "the shake repeats")
})

check("angles fold into -180..180, the range the field shows", () => {
  assert.deepEqual(lastWrite(type(turnable(), "270")).styles, [{ property: "rotate", value: "-90deg" }])
  assert.equal(turnable({ transforms: { rotate: "540deg" } }).rotation().value, "180")
})

check("Rotate 90° right adds a quarter turn clockwise", () => {
  const view = turnable().press("Rotate 90° right")
  assert.deepEqual(lastWrite(view).styles, [{ property: "rotate", value: "90deg" }])
  assert.equal(lastWrite(view).target, view.element)
  const late = turnable({ transforms: { rotate: "135deg" } }).press("Rotate 90° right")
  assert.deepEqual(lastWrite(late).styles, [{ property: "rotate", value: "-135deg" }])
})

check("Flip horizontal mirrors the x scale, and pressing it again mirrors it back", () => {
  const view = turnable()
  assert.equal(view.button("Flip horizontal").getAttribute("aria-pressed"), "false")
  view.press("Flip horizontal")
  assert.deepEqual(lastWrite(view).styles, [{ property: "scale", value: "-1 1" }])
  const flipped = turnable({ transforms: { scale: "-1 1" } })
  assert.equal(flipped.button("Flip horizontal").getAttribute("aria-pressed"), "true")
  assert.equal(flipped.button("Flip vertical").getAttribute("aria-pressed"), "false")
  flipped.press("Flip horizontal")
  assert.deepEqual(lastWrite(flipped).styles, [{ property: "scale", value: "none" }])
})

check("the two flips combine, and keep a scale the element already had", () => {
  const both = turnable({ transforms: { scale: "-1 1" } }).press("Flip vertical")
  assert.deepEqual(lastWrite(both).styles, [{ property: "scale", value: "-1 -1" }])
  const sized = turnable({ transforms: { scale: "2" } }).press("Flip vertical")
  assert.deepEqual(lastWrite(sized).styles, [{ property: "scale", value: "2 -2" }])
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
