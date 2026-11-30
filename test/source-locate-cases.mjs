/**
 * `server/source-locate.mjs`: from what the page knows about a live element
 * (its owner chain, tag, classes, id, text, parent), the JSX element that
 * wrote it, and how sure that is.
 *
 * Every fixture is a small project written into a temp folder by the case.
 * The trap the locator exists for comes first: an element written in one
 * component and passed as a child into another must be answered with the
 * WRITING component's file, not the receiving one's.
 *
 * Usage: node test/source-locate-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"

import { resolveConfig } from "../config.mjs"
import { createSourceLocator, normalizeQuery } from "../server/source-locate.mjs"
import { createDesignLayerRoutes } from "../server/routes.mjs"

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack?.split("\n").slice(0, 3).join("\n       ") ?? error.message}`)
  }
}

const temps = []

async function project(files, raw = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "dl-locate-")))
  temps.push(root)
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "fixture", dependencies: { react: "19.0.0" } }))
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, contents, "utf8")
  }
  const config = resolveConfig({ projectRoot: root, ...raw }, { cwd: root })
  return { root, config, locator: createSourceLocator(config) }
}

/** The line in `source` that contains `needle`, 1-based. */
function lineOf(source, needle) {
  const index = source.split("\n").findIndex((line) => line.includes(needle))
  assert.ok(index >= 0, `fixture has no line with ${needle}`)
  return index + 1
}

// ── Fixtures ───────────────────────────────────────────────────────────────

const SHELL = `import { cn } from "../lib/cn"

export const CARD_PAD = "px-5"

export function CardFrame({ children, className }) {
  return (
    <section className={cn("overflow-hidden rounded-xl", className)}>
      <div className="px-5 pt-1 pb-6">{children}</div>
    </section>
  )
}

export function CardHeader({ title }) {
  return (
    <header className="flex flex-col gap-1 px-5">
      <h3 className="text-base font-medium">{title}</h3>
    </header>
  )
}
`

const CARDS = `import { cn } from "../lib/cn"
import { CardFrame, CardHeader, CARD_PAD } from "./frame"
import { HEADING_INVOICES } from "../copy"

const INDENT = "pl-7"

export function InvoiceSummaryCard({ items, open }) {
  return (
    <CardFrame>
      <CardHeader title={HEADING_INVOICES} />
      <div className={cn(CARD_PAD, "pt-1 pb-2")}>
        <ul className={cn("flex flex-col gap-2", INDENT)}>
          {items.map((item) => (
            <li key={item.id} className={cn("-mx-3", open && "bg-hover")}>
              <span className={\`truncate \${item.muted ? "opacity-50" : ""} text-sm\`}>{item.author}</span>
            </li>
          ))}
        </ul>
      </div>
    </CardFrame>
  )
}

export const Pill = ({ label }) => <span className="rounded-full px-2">{label}</span>
`

const COPY = `export const HEADING_INVOICES = "Invoice summary"
export const OTHER = "Something else"
`

const CN = `export function cn(...parts) { return parts.filter(Boolean).join(" ") }
`

const base = {
  "src/cards/frame.tsx": SHELL,
  "src/cards/BillingCards.tsx": CARDS,
  "src/copy.ts": COPY,
  "src/lib/cn.ts": CN,
}

// ── The trap ───────────────────────────────────────────────────────────────

console.log("\nThe writing component, not the receiving one")

await check("an element written in B and rendered inside A is answered with B's file", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({
    tagName: "div",
    classes: ["px-5", "pt-1", "pb-2"],
    owners: ["InvoiceSummaryCard", "CardRenderer", "App"],
    parentTagName: "section",
    parentClasses: ["overflow-hidden", "rounded-xl"],
  })
  assert.equal(answer.confidence, "exact", JSON.stringify(answer))
  assert.equal(answer.file, "src/cards/BillingCards.tsx")
  assert.equal(answer.line, lineOf(CARDS, 'cn(CARD_PAD, "pt-1 pb-2")'))
  assert.equal(answer.owner, "InvoiceSummaryCard")
})

await check("the receiving component's own element with the same tag is not the answer", async () => {
  const { locator } = await project(base)
  // CardFrame writes `<div className="px-5 pt-1 pb-6">`: `pb-6` is not on the live element.
  const answer = await locator.locate({ tagName: "div", classes: ["px-5", "pt-1", "pb-2"], owners: ["CardFrame"] })
  assert.notEqual(answer.file, "src/cards/frame.tsx")
  assert.notEqual(answer.confidence, "exact")
})

await check("with only the component stack (no owner), the unique match among its components wins", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({
    tagName: "div",
    classes: ["px-5", "pt-1", "pb-2"],
    components: ["CardFrame", "InvoiceSummaryCard", "CardRenderer"],
  })
  assert.equal(answer.confidence, "exact", JSON.stringify(answer))
  assert.equal(answer.file, "src/cards/BillingCards.tsx")
})

// ── Class strings as real code writes them ─────────────────────────────────

console.log("\ncn(...), constants and template literals")

await check("cn('a b', CONSTANT) with a local constant: every static piece must be on the element", async () => {
  const { locator } = await project(base)
  const hit = await locator.locate({ tagName: "ul", classes: ["flex", "flex-col", "gap-2", "pl-7"], owners: ["InvoiceSummaryCard"] })
  assert.equal(hit.confidence, "exact", JSON.stringify(hit))
  assert.equal(hit.line, lineOf(CARDS, '"flex flex-col gap-2", INDENT'))
  // `pl-7` comes from INDENT; an element without it was not written there.
  const miss = await locator.locate({ tagName: "ul", classes: ["flex", "flex-col", "gap-2"], owners: ["InvoiceSummaryCard"] })
  assert.equal(miss.confidence, "none", JSON.stringify(miss))
})

await check("a conditional class is optional: the element matches with it and without it", async () => {
  const { locator } = await project(base)
  for (const classes of [["-mx-3"], ["-mx-3", "bg-hover"]]) {
    const answer = await locator.locate({ tagName: "li", classes, owners: ["InvoiceSummaryCard"], parentTagName: "ul", parentClasses: ["flex", "flex-col", "gap-2", "pl-7"] })
    assert.equal(answer.confidence, "exact", `${classes}: ${JSON.stringify(answer)}`)
  }
})

await check("a template literal's whole words are required, its holes are not", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({ tagName: "span", classes: ["truncate", "text-sm", "opacity-50"], owners: ["InvoiceSummaryCard"] })
  assert.equal(answer.confidence, "exact", JSON.stringify(answer))
  assert.equal(answer.line, lineOf(CARDS, "truncate ${"))
})

await check("a host parent with a different tag rules a candidate out", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({ tagName: "li", classes: ["-mx-3"], owners: ["InvoiceSummaryCard"], parentTagName: "ol" })
  assert.equal(answer.confidence, "none", JSON.stringify(answer))
})

// ── Component shapes ───────────────────────────────────────────────────────

console.log("\nFunction, arrow, forwardRef, memo, default export, several per file")

const SHAPES = `import { forwardRef, memo } from "react"

export default function Page() {
  return <main className="page"><Fancy /></main>
}

export const Arrow = () => <p className="arrow-p">arrow</p>

export const Fancy = forwardRef(function FancyImpl(props, ref) {
  return <button ref={ref} className="fancy" {...props}>Go</button>
})

export const Boxed = memo(forwardRef((props, ref) => <div ref={ref} className="boxed" />))

function Helper() {
  return <aside className="helper" />
}

export class Legacy extends Object {
  render() { return <nav className="legacy" /> }
}
`

await check("each declaration shape is found under the name React reports", async () => {
  const { locator } = await project({ "src/Shapes.jsx": SHAPES })
  const cases = [
    ["main", ["page"], ["Page"]],
    ["p", ["arrow-p"], ["Arrow"]],
    ["button", ["fancy"], ["FancyImpl"]],
    ["button", ["fancy"], ["Fancy"]],
    ["div", ["boxed"], ["Boxed"]],
    ["aside", ["helper"], ["Helper"]],
    ["nav", ["legacy"], ["Legacy"]],
  ]
  for (const [tagName, classes, owners] of cases) {
    const answer = await locator.locate({ tagName, classes, owners })
    assert.equal(answer.confidence, "exact", `${owners}: ${JSON.stringify(answer)}`)
    assert.equal(answer.file, "src/Shapes.jsx")
    assert.equal(answer.line, lineOf(SHAPES, `className="${classes[0]}"`), owners.join())
  }
})

await check("an anonymous owner falls back to the file React 19 names", async () => {
  const { locator } = await project({ "src/Shapes.jsx": SHAPES })
  const answer = await locator.locate({ tagName: "div", classes: ["boxed"], owners: ["", "Page"], file: "/src/Shapes.jsx" })
  assert.equal(answer.confidence, "exact", JSON.stringify(answer))
  assert.equal(answer.file, "src/Shapes.jsx")
})

// ── Names and ambiguity ────────────────────────────────────────────────────

console.log("\nTwo components of one name, and an ambiguous element")

const CARD_A = `export function Card() {
  return <div className="card p-4">A</div>
}
`
const CARD_B = `export function Card() {
  return <div className="card p-4">B</div>
}
`

await check("two components of one name, both matching: likely with both files, never exact", async () => {
  const { locator } = await project({ "src/a/Card.tsx": CARD_A, "src/b/Card.tsx": CARD_B })
  const answer = await locator.locate({ tagName: "div", classes: ["card", "p-4"], owners: ["Card"] })
  assert.equal(answer.confidence, "likely", JSON.stringify(answer))
  assert.equal(answer.file, null)
  assert.deepEqual(answer.candidates.map((c) => c.file).sort(), ["src/a/Card.tsx", "src/b/Card.tsx"])
})

await check("the file React names settles two components of one name", async () => {
  const { locator } = await project({ "src/a/Card.tsx": CARD_A, "src/b/Card.tsx": CARD_B })
  const answer = await locator.locate({ tagName: "div", classes: ["card", "p-4"], owners: ["Card"], file: "/src/b/Card.tsx" })
  assert.equal(answer.confidence, "exact", JSON.stringify(answer))
  assert.equal(answer.file, "src/b/Card.tsx")
})

await check("text decides between two same-named components when only one writes it", async () => {
  const { locator } = await project({ "src/a/Card.tsx": CARD_A, "src/b/Card.tsx": CARD_B })
  const answer = await locator.locate({ tagName: "div", classes: ["card", "p-4"], owners: ["Card"], text: "B" })
  // Text is a ranking signal, not a certainty: still likely, but B first.
  assert.equal(answer.confidence, "likely")
  assert.equal(answer.candidates[0].file, "src/b/Card.tsx")
})

const LIST = `export function List() {
  return (
    <div className="stack">
      <span className="item">One</span>
      <span className="item">Two</span>
    </div>
  )
}
`

await check("two identical elements in one component come back likely, ranked, not exact", async () => {
  const { locator } = await project({ "src/List.tsx": LIST })
  const answer = await locator.locate({ tagName: "span", classes: ["item"], owners: ["List"] })
  assert.equal(answer.confidence, "likely", JSON.stringify(answer))
  assert.equal(answer.candidates.length, 2)
  assert.equal(answer.file, null, "a likely answer named a file as fact")
})

await check("a dynamic class string beside a static one keeps the answer likely", async () => {
  const { locator } = await project({
    "src/Dyn.tsx": `export function Dyn({ cls }) {
  return (
    <section>
      <div className="row gap-2" />
      <div className={cls} />
    </section>
  )
}
`,
  })
  const answer = await locator.locate({ tagName: "div", classes: ["row", "gap-2"], owners: ["Dyn"] })
  assert.equal(answer.confidence, "likely", JSON.stringify(answer))
  assert.equal(answer.candidates[0].line, 4, "the static match should rank first")
})

const FORM = `export function Form() {
  return (
    <form>
      <button type="button" className="btn">Cancel</button>
      <button type="submit" className="btn">Save</button>
    </form>
  )
}
`

await check("a static attribute the live element contradicts rules the candidate out; none sent rules nothing out", async () => {
  const { locator } = await project({ "src/Form.tsx": FORM })
  const sure = await locator.locate({ tagName: "button", classes: ["btn"], owners: ["Form"], attributes: { type: "submit" } })
  assert.equal(sure.confidence, "exact", JSON.stringify(sure))
  assert.equal(sure.line, lineOf(FORM, 'type="submit"'))
  const unsure = await locator.locate({ tagName: "button", classes: ["btn"], owners: ["Form"] })
  assert.equal(unsure.confidence, "likely", JSON.stringify(unsure))
})

await check("an owner the project does not declare: the next owner, at most likely", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({ tagName: "div", classes: ["px-5", "pt-1", "pb-2"], owners: ["LibraryTooltip", "InvoiceSummaryCard"] })
  assert.equal(answer.confidence, "likely", JSON.stringify(answer))
  assert.equal(answer.candidates[0].file, "src/cards/BillingCards.tsx")
})

await check("nothing to go on is none", async () => {
  const { locator } = await project(base)
  assert.equal((await locator.locate({ tagName: "div", classes: ["x"], owners: ["Nope"] })).confidence, "none")
  assert.equal((await locator.locate({ classes: ["x"] })).confidence, "none")
})

// ── Text and debug source ──────────────────────────────────────────────────

console.log("\nText from a constant, and React 18's own position")

await check("a text edit learns where the words are written, even when they sit in a constant", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({ tagName: "h3", classes: ["text-base", "font-medium"], owners: ["CardHeader"], text: "Invoice summary", wantText: true })
  assert.equal(answer.confidence, "exact", JSON.stringify(answer))
  assert.equal(answer.file, "src/cards/frame.tsx")
  assert.deepEqual(answer.textSources, [{ file: "src/copy.ts", line: 1, column: 33 }])
})

await check("React 18's _debugSource line is taken as exact when that line writes the tag", async () => {
  const { root, locator } = await project(base)
  const line = lineOf(CARDS, 'cn(CARD_PAD, "pt-1 pb-2")')
  const answer = await locator.locate({ tagName: "div", classes: [], owners: ["InvoiceSummaryCard"], file: path.join(root, "src/cards/BillingCards.tsx"), line })
  assert.equal(answer.confidence, "exact")
  assert.equal(answer.via, "debug-source")
  assert.equal(answer.file, "src/cards/BillingCards.tsx")
  assert.equal(answer.line, line)
})

// ── Containment and bounds ─────────────────────────────────────────────────

console.log("\nProject paths, caches and budget")

await check("a file hint outside the project is ignored, and no answer names a file outside it", async () => {
  const { locator } = await project(base)
  const answer = await locator.locate({ tagName: "div", classes: ["px-5"], owners: ["InvoiceSummaryCard"], file: "/etc/passwd", line: 1 })
  assert.notEqual(answer.via, "debug-source")
  for (const file of [answer.file, ...answer.candidates.map((c) => c.file)].filter(Boolean)) {
    assert.ok(!file.startsWith("/") && !file.startsWith(".."), file)
  }
})

await check("denylisted and non-source files are never read", async () => {
  const { locator } = await project({
    ...base,
    "src/thing.config.tsx": `export function Secret() { return <div className="leak" /> }`,
    "node_modules/x/index.jsx": `export function Secret() { return <div className="leak" /> }`,
  })
  const answer = await locator.locate({ tagName: "div", classes: ["leak"], owners: ["Secret"] })
  assert.equal(answer.confidence, "none", JSON.stringify(answer))
})

await check("an edited file is read again (cache keyed by mtime)", async () => {
  const { root, locator } = await project({ "src/List.tsx": LIST })
  assert.equal((await locator.locate({ tagName: "span", classes: ["item"], owners: ["List"] })).confidence, "likely")
  const file = path.join(root, "src/List.tsx")
  await fs.writeFile(file, LIST.replace('<span className="item">Two</span>', '<span className="other">Two</span>'))
  const later = new Date(Date.now() + 5000)
  await fs.utimes(file, later, later)
  assert.equal((await locator.locate({ tagName: "span", classes: ["item"], owners: ["List"] })).confidence, "exact")
})

await check("an answer past the budget is none with reason timeout, not a stall", async () => {
  const { config } = await project(base)
  const slow = createSourceLocator(config, { budgetMs: 1, parse: () => {
    const until = Date.now() + 30
    while (Date.now() < until);
    return { program: { body: [] } }
  } })
  const started = Date.now()
  const answer = await slow.locate({ tagName: "div", classes: ["px-5"], owners: ["InvoiceSummaryCard"] })
  assert.equal(answer.reason, "timeout", JSON.stringify(answer))
  assert.ok(Date.now() - started < 1000)
})

await check("the query is trimmed to safe shapes", () => {
  const query = normalizeQuery({ tagName: "<script>", owners: ["Connect(Card)", "a b", 5], classes: ["x", 3], line: -2 })
  assert.equal(query.tagName, "")
  assert.deepEqual(query.owners, ["Card", "", ""])
  assert.deepEqual(query.classes, ["x"])
  assert.equal(query.line, 0)
})

// ── The route ──────────────────────────────────────────────────────────────

console.log("\nPOST /source/locate")

async function serve(config) {
  const routes = createDesignLayerRoutes(config)
  const server = http.createServer((req, res) => {
    if (!routes.handle(req, res)) {
      res.statusCode = 404
      res.end()
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { server, url: `http://127.0.0.1:${server.address().port}${config.apiPrefix}/source/locate` }
}

await check("the route answers a React host, refuses a non-JSON body, and refuses an Angular host", async () => {
  const { config, root } = await project(base)
  const { server, url } = await serve(config)
  try {
    const ok = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tagName: "div", classes: ["px-5", "pt-1", "pb-2"], owners: ["InvoiceSummaryCard"] }),
    })
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.equal(body.confidence, "exact")
    assert.equal(body.file, "src/cards/BillingCards.tsx")
    const refused = await fetch(url, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })
    assert.equal(refused.status, 415)
  } finally {
    server.close()
  }
  const angular = resolveConfig({ projectRoot: root, host: { framework: "angular" } }, { cwd: root })
  const second = await serve(angular)
  try {
    const answer = await fetch(second.url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    assert.equal(answer.status, 409)
  } finally {
    second.server.close()
  }
})

for (const root of temps) await fs.rm(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
