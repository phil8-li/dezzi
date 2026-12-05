/**
 * A direct edit is a note: one plain sentence for the designer, and detailed
 * instructions for the agent in the brief.
 *
 * 1. `editNoteText` says each kind of edit in the Design panel's words.
 * 2. `editInstructions` gives the agent the exact declaration, the Tailwind
 *    class to write (or the project's own styling on a non-Tailwind host), and
 *    where the change belongs.
 * 3. Text typed on the page through the engine's double-click editor becomes a
 *    note and an undo step, and the writer never sends the engine's
 *    `updateText`, which wrote the file on the spot.
 *
 * Usage: node test/edit-notes-cases.mjs
 */

import assert from "node:assert/strict"
import nodeFs from "node:fs"
import nodePath from "node:path"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR as PACKAGE } from "./host.mjs"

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

const dom = new JSDOM('<!doctype html><html><body><main id="app"></main></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement",
  "Event", "CustomEvent", "MouseEvent", "FocusEvent", "MutationObserver",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { editInstructions, editNoteText, utilityFor } from "./src/annotations/edit-words"
      export { dropLastEdit, edits, recordEdit, resetJournalForTest } from "./src/annotations/journal"
      export { componentUsage, sharedComponentWarning, resetComponentUsageForTest } from "./src/core/component-usage"
      export { createWriter } from "./src/core/writer"
      export { installTextEditNotes } from "./src/canvas/text-edit"
      export { undo, resetHistory } from "./src/core/history"
      export { addAnnotation, annotations, updateAnnotation, updateSettings, resetAnnotationsForTest } from "./src/annotations/store"
      export { buildAnnotationBrief } from "./src/annotations/output"
    `,
    resolveDir: PACKAGE,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
})
const source = bundled.outputFiles[0].text

/**
 * The bundle under one host config. `config` is read once at module load, so
 * a second host is a second evaluation; the counter keeps the data URLs apart.
 */
let evaluations = 0
async function load(host, designSystem) {
  globalThis.__DESIGNLAYER_CONFIG__ = host ? { host, ...(designSystem ? { designSystem } : {}) } : undefined
  evaluations += 1
  return import(`data:text/javascript;base64,${Buffer.from(`${source}\n//${evaluations}`).toString("base64")}`)
}

const ui = await load({ framework: "react", tailwind: true })

/** An edit record as the journal stores one. */
function edit(property, from, to, target = {}) {
  return {
    id: "edit-1",
    createdAt: new Date().toISOString(),
    property,
    from,
    to,
    target: {
      tagName: "div",
      componentName: "PlanCard",
      className: "",
      id: null,
      selector: "div",
      text: "",
      filePath: null,
      lineNumber: null,
      ancestry: [],
      computed: {},
      components: [],
      ...target,
    },
  }
}

console.log("\nThe note: one plain sentence")

await check("each kind of edit reads as a sentence in the Design panel's words", () => {
  const cases = [
    [edit("border-radius", "12px", "20px"), "Change the corner radius to 20px (was 12px)"],
    [edit("width", "", "200px"), "Set the width to 200px"],
    [edit("padding-left", "24px", "32px"), "Change the left padding to 32px (was 24px)"],
    [edit("gap", "16px", "24px"), "Change the gap to 24px (was 16px)"],
    [edit("opacity", "1", "0.5"), "Change the opacity to 50% (was 100%)"],
    [edit("font-weight", "400", "700"), "Change the font weight to Bold (was Regular)"],
    [edit("background-color", "rgb(255, 255, 255)", "rgb(255, 0, 102)"), "Change the fill color to #FF0066 (was #FFFFFF)"],
    [edit("color", "", "rgba(0, 0, 0, 0.3)"), "Set the text color to #000000 at 30%"],
    [edit("rotate", "none", "45deg"), "Change the rotation to 45° (was none)"],
    [edit("display", "block", "flex"), "Add auto layout"],
    [edit("display", "flex", "block"), "Remove auto layout"],
    [edit("display", "block", "none"), "Hide this element"],
    [edit("visibility", "visible", "hidden"), "Hide this element, keeping its space"],
    [edit("flex-direction", "row", "column"), "Stack its items vertically"],
    [edit("overflow", "visible", "hidden"), "Clip its content"],
    [edit("justify-content", "normal", "space-between"), "Space its items apart (auto gap)"],
    [edit("text-align", "start", "center"), "Center the text"],
    [edit("scale", "none", "-1 1"), "Flip it horizontally"],
    [edit("transform", "none", "translate(4px, -2px)"), "Move it 4px right and 2px up"],
    [edit("box-shadow", "none", "0 2px 8px #0003"), "Add a shadow: 0 2px 8px #0003"],
    [edit("filter", "none", "blur(2px)"), "Add a layer blur of 2px"],
    [edit("text", "Pro plan", "Team plan"), "Change the text to “Team plan” (was “Pro plan”)"],
    [edit("icon", "Star", "Heart"), "Swap the icon to Heart (was Star)"],
    [edit("class", "btn btn--outlined", "btn btn--filled"), "Replace the class btn--outlined with btn--filled"],
    [edit("remove", "<div>", ""), "Delete this element"],
    [edit("reorder", "", "front"), "Bring it to the front of its siblings"],
    [edit("reorder", "", 'before:button "Save"'), 'Move it before button "Save"'],
    [edit("attribute:variant", "outline", "solid"), "Change the variant prop to solid (was outline)"],
  ]
  for (const [record, sentence] of cases) assert.equal(ui.editNoteText(record), sentence, record.property)
})

// The align row writes these on the selected element itself (one child, not the parent).
await check("a child's own alignment reads as its place in its parent or its grid cell", () => {
  assert.equal(ui.editNoteText(edit("align-self", "", "center")), "Set the alignment in its parent to center")
  assert.equal(ui.editNoteText(edit("justify-self", "", "center")), "Set the alignment in its grid cell to center")
  assert.equal(
    ui.editNoteText(edit("justify-self", "auto", "end")),
    "Change the alignment in its grid cell to end (was auto)"
  )
})

// The Position row edits an absolute element's own offsets.
await check("a right offset edit says Change the right offset to 12px (was -8px)", () => {
  const record = edit("right", "-8px", "12px", { className: "absolute -right-2 top-0" })
  assert.equal(ui.editNoteText(record), "Change the right offset to 12px (was -8px)")
  const lines = ui.editInstructions(record)
  assert.ok(lines.some((line) => line.includes("right-[12px]")), lines.join("\n"))
  assert.ok(lines.some((line) => line.includes("-right-2")), `the old class is not named:\n${lines.join("\n")}`)
})

await check("a long text is cut in the sentence, never in the instructions", () => {
  const long = "Plans scale with your team, from a single seat to the whole company, with no surprises"
  const record = edit("text", "Short", long)
  assert.match(ui.editNoteText(record), /^Change the text to “.{59}…” \(was “Short”\)$/)
  assert.ok(ui.editInstructions(record)[0].includes(long), "the agent lost the end of the copy")
})

console.log("\nThe brief: instructions for the agent")

await check("a style edit names the declaration, the Tailwind swap and where to make it", () => {
  const lines = ui.editInstructions(edit("border-radius", "12px", "20px", { className: "box rounded-xl bg-blue" }))
  assert.deepEqual(lines, [
    "Set `border-radius: 20px` on this element. It is `12px` now.",
    "Tailwind: replace `rounded-xl` with `rounded-[20px]`.",
    "Edit the JSX or template of <PlanCard> that renders this element.",
  ])
})

/*
 * The token line sent an agent hunting for tokens (measured: 102 s against
 * 120 s on one send). It is said only when DesignLayer knows tokens on that
 * axis, and it says where they are.
 */
await check("no tokens known: the arbitrary value carries no token line", () => {
  const lines = ui.editInstructions(edit("border-radius", "12px", "20px", { className: "box rounded-xl" }))
  assert.ok(!lines.some((line) => /token/i.test(line)), lines.join("\n"))
})

await check("tokens on the axis: the line names the token with this value, or where the tokens are", async () => {
  const system = {
    name: "Acme",
    radii: [
      { id: "radius:md", name: "radius/md", category: "radius", values: { default: 12 }, cssVar: "--radius-md" },
      { id: "radius:lg", name: "radius/lg", category: "radius", values: { default: 20 }, cssVar: "--radius-lg" },
    ],
  }
  const tokened = await load({ framework: "react", tailwind: true }, system)
  const matched = tokened.editInstructions(edit("border-radius", "12px", "20px", { className: "box rounded-xl" }))
  assert.equal(matched[2], "The design token radius/lg (`--radius-lg`) has this value. Use it in place of the arbitrary value.")
  const other = tokened.editInstructions(edit("border-radius", "12px", "22px", { className: "box rounded-xl" }))
  assert.equal(
    other[2],
    "The Acme design system has corner radius tokens, written as `--radius-md`, `--radius-lg`. If one of them has this value, use it in place of the arbitrary value."
  )
  // Another axis with no tokens says nothing.
  const gap = tokened.editInstructions(edit("gap", "8px", "18px", { className: "flex gap-2" }))
  assert.ok(!gap.some((line) => /token/i.test(line)), gap.join("\n"))
})

await check("a picked token is named to the agent, and the generic token line is gone", () => {
  const token = { name: "radius/lg", cssVar: "--radius-lg", value: "20px", utility: "rounded-lg" }
  const bound = { ...edit("border-radius", "12px", "var(--radius-lg, 20px)", { className: "box rounded-xl" }), token }
  assert.deepEqual(ui.editInstructions(bound), [
    "Set `border-radius` on this element to the design token radius/lg. It is `12px` now.",
    "The designer picked the token radius/lg (`--radius-lg`, 20px). Use that token the way this project writes it, as its utility class or `var(--radius-lg)`, not the literal value.",
    "Its utility class is `rounded-lg`.",
    "Edit the JSX or template of <PlanCard> that renders this element.",
  ])
  assert.equal(ui.editNoteText(bound), "Change the corner radius to radius/lg (was 12px)")
})

await check("a later plain edit of the same property clears the token", () => {
  ui.resetJournalForTest()
  window.document.body.innerHTML = '<div id="card"></div>'
  const card = window.document.getElementById("card")
  const writer = ui.createWriter(makeBridge())
  const token = { name: "radius/lg", cssVar: "--radius-lg", value: "20px", utility: null }
  writer.applyStyles(selectionFor(card), [{ property: "border-radius", value: "var(--radius-lg, 20px)", token }], "Apply radius/lg")
  assert.deepEqual(ui.edits()[0].token, token, "the note forgot which token was picked")
  writer.applyStyles(selectionFor(card), [{ property: "border-radius", value: "24px" }], "Corner radius")
  assert.equal(ui.edits().length, 1)
  assert.equal(ui.edits()[0].token, undefined, "a plain value still names the old token")
  ui.undo()
  assert.deepEqual(ui.edits()[0].token, token, "undo did not bring the token back with the value")
})

await check("a stylesheet auto margin is noted as auto, and Undo puts the keyword back", () => {
  ui.resetJournalForTest()
  window.document.body.innerHTML = '<div id="card"></div>'
  const card = window.document.getElementById("card")
  // getComputedStyle reports the used pixels; the style map keeps the keyword.
  card.computedStyleMap = () => ({ get: (name) => (name === "margin-left" ? { toString: () => "auto" } : undefined) })
  const writer = ui.createWriter(makeBridge())
  writer.applyStyles(selectionFor(card), [{ property: "margin-left", value: "24px" }], "Set left margin")
  assert.equal(ui.editNoteText(ui.edits()[0]), "Change the left margin to 24px (was auto)")
  ui.undo()
  assert.equal(card.style.marginLeft, "auto")
})

await check("a margin set to auto, or below 0, gets one brief line that says how to keep it", () => {
  const AUTO = "`auto` takes the free space on that side; with `auto` on both sides the element is centered. Write the keyword, not a pixel value."
  const NEGATIVE = "A negative margin pulls the element over its neighbor. Keep it negative; do not swap it for a transform or a position offset."
  assert.ok(ui.editInstructions(edit("margin-left", "24px", "auto")).includes(AUTO))
  assert.equal(ui.editNoteText(edit("margin-left", "24px", "auto")), "Change the left margin to auto (was 24px)")
  assert.ok(ui.editInstructions(edit("margin-top", "0px", "-8px")).includes(NEGATIVE))
  const plainLines = ui.editInstructions(edit("margin-top", "0px", "8px"))
  assert.ok(!plainLines.includes(AUTO) && !plainLines.includes(NEGATIVE), plainLines.join("\n"))
  assert.ok(!ui.editInstructions(edit("padding-top", "0px", "8px")).includes(NEGATIVE))
})

await check("a value on the theme scale gets its named class and no token hint", () => {
  const lines = ui.editInstructions(edit("padding", "16px", "24px", { className: "p-4" }))
  assert.ok(lines.includes("Tailwind: replace `p-4` with `p-6`."), lines.join("\n"))
  assert.ok(!lines.some((line) => line.includes("token")), "a scale value was sent to look for a token")
})

/*
 * `tailwind.ts` returns a negative spacing step as the signed token `-2`, and
 * the class used to be built as prefix-token: `mt--2`, which Tailwind does not
 * compile. The sign goes before the stem.
 */
await check("a negative margin names Tailwind's own negative class", () => {
  assert.equal(ui.utilityFor("margin-top", "-8px"), "-mt-2")
  assert.equal(ui.utilityFor("margin-left", "-16px"), "-ml-4")
  assert.equal(ui.utilityFor("margin-top", "8px"), "mt-2")
  const lines = ui.editInstructions(edit("margin-top", "0px", "-8px", { className: "box" }))
  assert.ok(lines.includes("Tailwind: add `-mt-2`."), lines.join("\n"))
  assert.ok(!lines.some((line) => line.includes("--")), "a class with a double dash reached the brief")
})

await check("a drag says to move it through the layout, not a transform", () => {
  const lines = ui.editInstructions(edit("transform", "none", "translate(24px, 0px)"))
  assert.match(lines[1], /^The designer dragged it 24px right\. Get it there through the layout/)
  assert.ok(!lines.some((line) => line.startsWith("Tailwind")), "a drag was turned into a transform class")
})

await check("text, delete, icon and reorder each say how to change the source", () => {
  assert.match(ui.editInstructions(edit("text", "Pro plan", "Team plan"))[1], /prop, a variable, a translation file or a CMS/)
  assert.match(ui.editInstructions(edit("remove", "<div>", ""))[1], /import, handler or state/)
  assert.match(ui.editInstructions(edit("icon", "Star", "Heart"))[0], /from the icon set the project already uses/)
  const move = ui.editInstructions(edit("reorder", "", "back"))
  assert.equal(move[0], "Move this element in the source so it is the last child of its parent.")
  assert.match(move[1], /not z-index/)
})

await check("a host without Tailwind is told to use its own styling, not a class", async () => {
  const plain = await load({ framework: "angular", tailwind: false })
  const lines = plain.editInstructions(edit("border-radius", "12px", "20px", { className: "card" }))
  assert.ok(!lines.some((line) => line.startsWith("Tailwind")), lines.join("\n"))
  assert.match(lines[1], /the way this project already styles the element/)
})

console.log("\nText typed on the page")

/** A selection the writer and the listener both accept. */
function selectionFor(element) {
  return { element, tagName: element.tagName.toLowerCase(), componentName: "PlanCard", source: null, key: "plan" }
}

function makeBridge() {
  const sent = []
  return { sent, send: (message) => sent.push(message), store: {}, elementInfo: () => null }
}

/** The engine's editor, as the DOM sees it: editable, focused, typed in, closed. */
function typeOnPage(element, html) {
  element.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }))
  element.setAttribute("contenteditable", "true")
  element.tabIndex = -1
  element.focus()
  element.innerHTML = html
  element.removeAttribute("contenteditable")
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

await check("a text edit in the engine's editor becomes a note and one undo step", async () => {
  ui.resetJournalForTest()
  ui.resetHistory()
  window.document.body.innerHTML = '<h2 id="title">Pro <b>plan</b></h2>'
  const title = window.document.getElementById("title")
  let selection = [selectionFor(title)]
  let refreshed = 0
  const context = {
    getState: () => ({ selection }),
    selectMany: (elements) => {
      selection = elements.map(selectionFor)
    },
    refresh: () => {
      refreshed += 1
    },
  }
  const bridge = makeBridge()
  ui.installTextEditNotes(context, ui.createWriter(bridge))

  typeOnPage(title, "Team <b>plan</b>")
  await settle()

  const [note] = ui.edits()
  assert.ok(note, "the text edit left no note")
  assert.equal(note.property, "text")
  assert.equal(note.from, "Pro plan")
  assert.equal(note.to, "Team plan")
  assert.equal(ui.editNoteText(note), "Change the text to “Team plan” (was “Pro plan”)")
  assert.deepEqual(bridge.sent, [], "the text edit went to the source")
  assert.equal(refreshed, 1, "the panels were not told the layer's words changed")

  // Undo puts the markup back, inline children and all, and takes the note.
  assert.equal(ui.undo(), "Edit text")
  assert.equal(title.innerHTML, "Pro <b>plan</b>")
  assert.equal(ui.edits().length, 0)
})

await check("typing in the app's own editable field is using the app, not an edit", async () => {
  ui.resetJournalForTest()
  window.document.body.innerHTML = '<div id="field" contenteditable="true">Draft</div>'
  const field = window.document.getElementById("field")
  const context = { getState: () => ({ selection: [selectionFor(field)] }), selectMany: () => {}, refresh: () => {} }
  ui.installTextEditNotes(context, ui.createWriter(makeBridge()))
  field.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }))
  field.focus()
  field.textContent = "Draft two"
  field.blur()
  await settle()
  assert.equal(ui.edits().length, 0)
})

await check("applyText previews the copy and never sends the engine's updateText", () => {
  ui.resetJournalForTest()
  window.document.body.innerHTML = '<p id="copy">Plans scale with your team.</p>'
  const copy = window.document.getElementById("copy")
  const bridge = makeBridge()
  const selection = { ...selectionFor(copy), source: { filePath: "src/App.jsx", lineNumber: 4, columnNumber: 6, componentName: "App" } }
  ui.createWriter(bridge).applyText(selection, "Plans grow with you.")
  assert.equal(copy.textContent, "Plans grow with you.")
  assert.deepEqual(bridge.sent, [], "the writer still writes text to the file")
  assert.equal(ui.edits()[0]?.to, "Plans grow with you.")
})

console.log("\nWho wrote it, and where (the source locator's answer on the target)")

/*
 * The timing run's padding edit: written in InvoiceSummaryCard, passed as a
 * child into CardFrame. The old instruction named <CardFrame>, and a fast
 * model put the padding on the shell every card shares.
 */
await check("an owner that is not the nearest component is named, with the file when exact", () => {
  const lines = ui.editInstructions(edit("padding-bottom", "8px", "16px", {
    className: "px-5 pt-1 pb-2",
    componentName: "CardFrame",
    owner: "InvoiceSummaryCard",
    filePath: "src/cards/BillingCards.tsx",
    lineNumber: 93,
    sourceConfidence: "exact",
  }))
  assert.deepEqual(lines, [
    "Set `padding-bottom: 16px` on this element. It is `8px` now.",
    "Tailwind: replace `pb-2` with `pb-4`.",
    "Edit the JSX of <InvoiceSummaryCard> that renders this element, in `src/cards/BillingCards.tsx:93`.",
    "<InvoiceSummaryCard> passes this element into <CardFrame>. Change it where <InvoiceSummaryCard> writes it, not in <CardFrame>, which other elements share.",
  ])
})

await check("a likely answer names its guesses as guesses, and no file as fact", () => {
  const lines = ui.editInstructions(edit("gap", "8px", "12px", {
    className: "flex gap-2",
    owner: "PlanCard",
    sourceConfidence: "likely",
    sourceCandidates: [{ file: "src/a/Card.tsx", line: 4 }, { file: "src/b/Card.tsx", line: 9 }],
  }))
  assert.ok(lines.includes("Edit the JSX of <PlanCard> that renders this element."), lines.join("\n"))
  assert.ok(lines.includes("It is probably at one of `src/a/Card.tsx:4`, `src/b/Card.tsx:9`; check which one before you edit."), lines.join("\n"))
  assert.ok(!lines.some((line) => line.includes("passes this element")), "owner and nearest are the same component")
})

await check("a text edit says where the words are written when the locator found them", () => {
  const lines = ui.editInstructions(edit("text", "Invoice summary", "Reviewer feedback", {
    owner: "CardHeader",
    filePath: "src/cards/frame.tsx",
    lineNumber: 20,
    sourceConfidence: "exact",
    textSources: [{ file: "src/copy.ts", line: 12 }],
  }))
  assert.ok(lines.includes("The text is written at `src/copy.ts:12`. Change it there."), lines.join("\n"))
  assert.ok(lines.includes("The element is written in <CardHeader>, at `src/cards/frame.tsx:20`."), lines.join("\n"))
})

await check("a delete names the owner too", () => {
  const lines = ui.editInstructions(edit("remove", "<div>", "", { owner: "Hero", componentName: "Section" }))
  assert.equal(lines[0], "Delete this element from the JSX of <Hero> that renders this element.")
  assert.ok(lines.some((line) => line.startsWith("<Hero> passes this element into <Section>.")), lines.join("\n"))
})

/*
 * `pb-4` is 16px only on Tailwind's default scale. A class that is not the
 * default name for the value it gives now (`rounded-soft` for 16px) says the
 * theme has its own scale, which the editor cannot read.
 */
await check("on a theme with its own scale, the swap names the class to replace and not a guessed step", () => {
  const custom = ui.editInstructions(edit("padding-bottom", "8px", "16px", { className: "pb-tight" }))
  const plain = ui.editInstructions(edit("padding-bottom", "8px", "16px", { className: "pb-2" }))
  assert.ok(plain.includes("Tailwind: replace `pb-2` with `pb-4`."), plain.join("\n"))
  assert.ok(
    custom.includes("Tailwind: replace `pb-tight` with this project's class for `16px`. Its theme does not use the default scale, so `pb-4` may not be 16px here."),
    custom.join("\n")
  )
  // An arbitrary value means the same on any scale, so it is still named.
  const arbitrary = ui.editInstructions(edit("border-radius", "16px", "20px", { className: "rounded-soft" }))
  assert.ok(arbitrary.includes("Tailwind: replace `rounded-soft` with `rounded-[20px]`."), arbitrary.join("\n"))
})

console.log("\nTailwind on a host the server could not tell")

await check("a page that loads Tailwind gets the class swap even when the host config says no Tailwind", async () => {
  window.document.head.innerHTML = '<script src="https://cdn.tailwindcss.com"></script>'
  const cdn = await load({ framework: "react", tailwind: false })
  const lines = cdn.editInstructions(edit("padding-bottom", "8px", "16px", { className: "px-5 pt-1 pb-2" }))
  assert.ok(lines.includes("Tailwind: replace `pb-2` with `pb-4`."), lines.join("\n"))
  window.document.head.innerHTML = ""
  const none = await load({ framework: "react", tailwind: false })
  const plain = none.editInstructions(edit("padding-bottom", "8px", "16px", { className: "px-5 pt-1 pb-2" }))
  assert.ok(!plain.some((line) => line.startsWith("Tailwind:")), plain.join("\n"))
})

console.log("\nTokens with this value")

const SPACING = {
  name: "Acme",
  spacing: [
    { id: "space:4", name: "space/4", category: "spacing", values: { default: 18 }, cssVar: "--space-4" },
    { id: "gap:md", name: "gap/md", category: "spacing", values: { default: 18 }, cssVar: "--gap-md" },
    { id: "space:6", name: "space/6", category: "spacing", values: { default: 22 }, cssVar: "--space-6" },
  ],
}

/*
 * Two tokens with one value mean different things (a step on the scale and
 * the gap of a layout), and the catalog cannot say which role this element
 * plays. The line used to name the first and an agent took it as the answer.
 */
await check("two tokens with this value: both are named, neither is chosen", async () => {
  const tokened = await load({ framework: "react", tailwind: true }, SPACING)
  const lines = tokened.editInstructions(edit("gap", "8px", "18px", { className: "flex gap-2" }))
  const line = lines.find((text) => /token/i.test(text))
  assert.equal(
    line,
    "Design tokens space/4 (`--space-4`) and gap/md (`--gap-md`) have this value. Use the one that fits this element's role.",
    lines.join("\n")
  )
  // One equal token is still named as the one to use.
  const one = tokened.editInstructions(edit("gap", "8px", "22px", { className: "flex gap-2" }))
  assert.ok(one.includes("The design token space/6 (`--space-6`) has this value. Use it in place of the arbitrary value."), one.join("\n"))
})

await check("a non-Tailwind host: a matched token is named after the generic line, and no match says nothing", async () => {
  window.document.head.innerHTML = ""
  const plain = await load({ framework: "react", tailwind: false }, SPACING)
  const lines = plain.editInstructions(edit("gap", "8px", "22px"))
  assert.deepEqual(lines.slice(0, 3), [
    "Set `gap: 22px` on this element. It is `8px` now.",
    "Write it the way this project already styles the element (its stylesheet, class or token), not as an inline style.",
    "The design token space/6 (`--space-6`) has this value. Use it in place of the raw value.",
  ])
  const none = plain.editInstructions(edit("gap", "8px", "20px"))
  assert.ok(!none.some((text) => /token/i.test(text.replace("class or token", ""))), none.join("\n"))
})

console.log("\nA shared component")

/** Fill the usage cache the way the Changes tab row does: one lookup, answered. */
async function knownUsage(bundle, name, answer) {
  const saved = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ name, refused: "", truncated: false, ...answer }) })
  try {
    bundle.componentUsage(name)
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  } finally {
    globalThis.fetch = saved
  }
}

await check("a component used in 5 places: the instructions say so", async () => {
  const shared = await load({ framework: "react", tailwind: true })
  const target = { className: "rounded-xl", componentName: "Button", owner: "Button", owners: ["Button", "PricingCard", "App"] }
  // Not counted yet: nothing is said, nothing waits, and no lookup starts.
  const saved = globalThis.fetch
  let lookups = 0
  globalThis.fetch = async () => {
    lookups += 1
    throw new Error("a note must not start a usage lookup")
  }
  try {
    assert.ok(!shared.editInstructions(edit("border-radius", "12px", "20px", target)).some((line) => /rendered in/.test(line)))
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(lookups, 0)
  } finally {
    globalThis.fetch = saved
  }
  await knownUsage(shared, "Button", { count: 5 })
  const lines = shared.editInstructions(edit("border-radius", "12px", "20px", target))
  assert.equal(
    lines.at(-1),
    "<Button> is rendered in 5 places. Changing it in <Button> changes all of them; if the note is about this one use, change it where <PricingCard> renders it.",
    lines.join("\n")
  )
  // The owner is another component: its line already sends the agent there.
  const passed = shared.editInstructions(edit("border-radius", "12px", "20px", { ...target, owner: "PricingCard", owners: ["PricingCard"] }))
  assert.ok(!passed.some((line) => /rendered in/.test(line)), passed.join("\n"))
  // One place is not shared.
  await knownUsage(shared, "Badge", { count: 1 })
  const single = shared.editInstructions(edit("border-radius", "12px", "20px", { ...target, componentName: "Badge", owner: null, owners: [] }))
  assert.ok(!single.some((line) => /rendered in/.test(line)), single.join("\n"))
})

await check("the Changes tab row's shared-component sentence", async () => {
  const shared = await load({ framework: "react", tailwind: true })
  await knownUsage(shared, "Button", { count: 5 })
  assert.equal(shared.sharedComponentWarning("Button"), "Button is used in 4 other places. This changes all of them.")
  await knownUsage(shared, "Card", { count: 300, truncated: true })
  assert.equal(shared.sharedComponentWarning("Card"), "Card is used in at least 299 other places. This changes all of them.")
  await knownUsage(shared, "Badge", { count: 1 })
  assert.equal(shared.sharedComponentWarning("Badge"), "")
})

console.log("\nThe width an edit was made at")

await check("an edit made below a breakpoint says so; one at full width does not", async () => {
  const documented = {
    breakpoints: [
      { id: "breakpoint:md", name: "md", category: "breakpoint", values: { default: 768 }, documented: true },
      { id: "breakpoint:lg", name: "lg", category: "breakpoint", values: { default: 1024 }, documented: true },
    ],
  }
  const host = await load({ framework: "react", tailwind: true }, documented)
  const narrow = host.editInstructions({ ...edit("padding-bottom", "8px", "16px", { className: "pb-2" }), pageWidth: 390 })
  assert.ok(
    narrow.includes("Made at 390px wide, below `md` (768px). If it is for narrow screens only, keep the current value from `md` up."),
    narrow.join("\n")
  )
  const wide = host.editInstructions({ ...edit("padding-bottom", "8px", "16px", { className: "pb-2" }), pageWidth: 1280 })
  assert.ok(!wide.some((line) => line.startsWith("Made at")), wide.join("\n"))
  // No documented steps: only the steps this element's own classes switch at
  // count, so a laptop-wide canvas below `2xl` says nothing.
  const plain = await load({ framework: "react", tailwind: true })
  const laptop = plain.editInstructions({ ...edit("padding-bottom", "8px", "16px", { className: "pb-2" }), pageWidth: 940 })
  assert.ok(!laptop.some((line) => line.startsWith("Made at")), laptop.join("\n"))
  const switching = plain.editInstructions({ ...edit("padding-bottom", "8px", "16px", { className: "pb-2 lg:pb-6" }), pageWidth: 940 })
  assert.ok(
    switching.includes("Made at 940px wide, below `lg` (1024px). If it is for narrow screens only, keep the current value from `lg` up."),
    switching.join("\n")
  )
})

/*
 * Breakpoints are min-width: `md:` is 768px and up. "Write it for that
 * breakpoint" read as `md:pb-4`, which changes nothing at 390px.
 */
await check("the breakpoint line keeps the old value from the step up, never writes the edit at it", async () => {
  const host = await load({ framework: "react", tailwind: true }, {
    breakpoints: [{ id: "breakpoint:md", name: "md", category: "breakpoint", values: { default: 768 }, documented: true }],
  })
  const lines = host.editInstructions({ ...edit("padding-bottom", "8px", "16px", { className: "pb-2" }), pageWidth: 390 })
  const line = lines.find((text) => text.startsWith("Made at"))
  assert.equal(line, "Made at 390px wide, below `md` (768px). If it is for narrow screens only, keep the current value from `md` up.")
  assert.ok(!/write it for/.test(line))
})

await check("a class edit that already names a viewport prefix carries no breakpoint line", async () => {
  const host = await load({ framework: "react", tailwind: true }, {
    breakpoints: [{ id: "breakpoint:lg", name: "lg", category: "breakpoint", values: { default: 1024 }, documented: true }],
  })
  const prefixed = host.editInstructions({
    ...edit("class", "grid grid-cols-1", "grid grid-cols-1 lg:grid-cols-3", { className: "grid grid-cols-1" }),
    pageWidth: 940,
  })
  assert.ok(!prefixed.some((line) => line.startsWith("Made at")), prefixed.join("\n"))
  // A class edit with no prefix still gets it.
  const bare = host.editInstructions({
    ...edit("class", "grid grid-cols-1", "grid grid-cols-2", { className: "grid grid-cols-1" }),
    pageWidth: 940,
  })
  assert.ok(bare.some((line) => line.startsWith("Made at 940px wide, below `lg`")), bare.join("\n"))
})

await check("with one documented step, the element's own switch point still counts", async () => {
  // The server sends the whole scale and flags the documented steps.
  const host = await load({ framework: "react", tailwind: true }, {
    breakpoints: [
      { id: "breakpoint:md", name: "md", category: "breakpoint", values: { default: 768 }, documented: true },
      { id: "breakpoint:lg", name: "lg", category: "breakpoint", values: { default: 1024 } },
    ],
  })
  const lines = host.editInstructions({ ...edit("padding-bottom", "8px", "16px", { className: "pb-2 lg:pb-6" }), pageWidth: 900 })
  assert.ok(lines.some((line) => line.startsWith("Made at 900px wide, below `lg` (1024px).")), lines.join("\n"))
})

await check("text, remove, reorder and prop edits carry no breakpoint line", async () => {
  const host = await load({ framework: "react", tailwind: true }, {
    breakpoints: [{ id: "breakpoint:md", name: "md", category: "breakpoint", values: { default: 768 }, documented: true }],
  })
  for (const [property, from, to] of [
    ["text", "Buy", "Buy now"],
    ["remove", "present", ""],
    ["reorder", "", "up 1"],
    ["attribute:variant", "primary", "ghost"],
  ]) {
    const lines = host.editInstructions({ ...edit(property, from, to, { className: "pb-2" }), pageWidth: 390 })
    assert.ok(!lines.some((line) => line.startsWith("Made at")), `${property}: ${lines.join("\n")}`)
  }
})

await check("a row continued after a resize keeps the width of its latest write, and undo restores the first", async () => {
  const host = await load({ framework: "react", tailwind: true })
  host.resetJournalForTest()
  host.resetHistory?.()
  const box = window.document.createElement("div")
  window.document.body.append(box)
  const root = window.document.documentElement.style
  try {
    root.setProperty("--de-left", "240px")
    root.setProperty("--de-right", "260px")
    host.recordEdit({ property: "padding-top", from: "4px", to: "8px", element: box })
    const first = host.edits()[0].pageWidth
    root.setProperty("--de-left", "0px")
    root.setProperty("--de-right", "0px")
    host.recordEdit({ property: "padding-top", from: "8px", to: "12px", element: box })
    assert.equal(host.edits().length, 1)
    assert.equal(host.edits()[0].pageWidth, window.innerWidth)
    host.dropLastEdit()
    assert.equal(host.edits()[0].pageWidth, first)
  } finally {
    root.removeProperty("--de-left")
    root.removeProperty("--de-right")
    box.remove()
    host.resetJournalForTest()
  }
})

await check("the journal records the canvas width an edit was made at", async () => {
  const host = await load({ framework: "react", tailwind: true })
  host.resetJournalForTest()
  const box = window.document.createElement("div")
  window.document.body.append(box)
  window.document.documentElement.style.setProperty("--de-left", "240px")
  window.document.documentElement.style.setProperty("--de-right", "260px")
  try {
    host.recordEdit({ property: "padding-top", from: "4px", to: "8px", element: box })
    assert.equal(host.edits()[0].pageWidth, window.innerWidth - 500)
  } finally {
    window.document.documentElement.style.removeProperty("--de-left")
    window.document.documentElement.style.removeProperty("--de-right")
    box.remove()
    host.resetJournalForTest()
  }
})

console.log("\nThe width a note was written at")

/** No notes in memory or in storage: the store reloads what storage holds. */
function freshNotes(host) {
  window.localStorage.clear()
  host.resetAnnotationsForTest()
}

const MD_DOCUMENTED = {
  breakpoints: [{ id: "breakpoint:md", name: "md", category: "breakpoint", values: { default: 768 }, documented: true }],
}
const WIDTH_LINE = "Made at 390px wide, below `md` (768px). If it is for narrow screens only, keep the current value from `md` up."

/** A typed note on the box, written while the canvas is `canvas` px wide (the jsdom window less the right panel). */
function noteAt(host, canvas, comment = "Too tight on a phone") {
  const root = window.document.documentElement.style
  root.setProperty("--de-left", "0px")
  root.setProperty("--de-right", `${window.innerWidth - canvas}px`)
  try {
    return host.addAnnotation({
      kind: "element",
      comment,
      url: window.location.href,
      rect: { x: 0, y: 0, width: 120, height: 40 },
      target: edit("padding", "", "").target,
      selectedText: null,
    })
  } finally {
    root.removeProperty("--de-left")
    root.removeProperty("--de-right")
  }
}

await check("a note records the canvas width it was written at, and a rewrite after a resize keeps it", async () => {
  const host = await load({ framework: "react", tailwind: true }, MD_DOCUMENTED)
  freshNotes(host)
  const note = noteAt(host, 390)
  assert.equal(note.pageWidth, 390)
  host.updateAnnotation(note.id, { comment: "Still too tight" })
  assert.equal(host.annotations()[0].pageWidth, 390)
  freshNotes(host)
})

await check("a note at 390px below `md` gets the width line at every detail level; a wide note gets none", async () => {
  const host = await load({ framework: "react", tailwind: true }, MD_DOCUMENTED)
  for (const outputDetail of ["standard", "detailed", "forensic"]) {
    freshNotes(host)
    host.updateSettings({ outputDetail })
    noteAt(host, 390)
    const lines = host.buildAnnotationBrief().split("\n")
    const feedback = lines.indexOf("**Feedback:** Too tight on a phone")
    assert.ok(feedback > 0, `${outputDetail}: ${lines.join("\n")}`)
    // Its own unlabeled line, right after the feedback.
    assert.equal(lines[feedback + 1], WIDTH_LINE, `${outputDetail}: ${lines.join("\n")}`)
  }
  freshNotes(host)
  host.updateSettings({ outputDetail: "compact" })
  noteAt(host, 390)
  const compact = host.buildAnnotationBrief()
  assert.match(compact, /: Too tight on a phone \(at 390px, below `md`\)$/m, compact)
  assert.ok(!compact.includes("Made at"), compact)
  for (const outputDetail of ["compact", "standard", "forensic"]) {
    freshNotes(host)
    host.updateSettings({ outputDetail })
    noteAt(host, 1280)
    const wide = host.buildAnnotationBrief()
    assert.ok(!/Made at|\(at \d+px/.test(wide), `${outputDetail}: ${wide}`)
  }
  freshNotes(host)
})

await check("a note stored before the width was recorded gets no width line", async () => {
  const host = await load({ framework: "react", tailwind: true }, MD_DOCUMENTED)
  freshNotes(host)
  host.updateSettings({ outputDetail: "standard" })
  const note = noteAt(host, 390)
  host.updateAnnotation(note.id, { pageWidth: undefined })
  assert.ok(!host.buildAnnotationBrief().includes("Made at"))
  freshNotes(host)
})

await check("notes and edits read the page width through one pageWidthNow, in the annotation store", async () => {
  const read = (file) => nodeFs.readFileSync(nodePath.join(PACKAGE, file), "utf8")
  assert.match(read("src/annotations/store.ts"), /export function pageWidthNow\(/)
  const journal = read("src/annotations/journal.ts")
  assert.match(journal, /import \{[^}]*\bpageWidthNow\b[^}]*\} from "\.\/store"/, "the edit journal does not take the store's reader")
  assert.doesNotMatch(journal, /function pageWidthNow\b/, "the edit journal keeps a width reader of its own")
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
