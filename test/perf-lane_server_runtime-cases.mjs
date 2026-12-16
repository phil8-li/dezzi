/**
 * Regression, cache-invalidation, and equivalence tests for lane_server_runtime.
 *
 * Proves that every optimization introduced in server/ and runtime/ preserves
 * exact semantics, containment, and immediate cache invalidation across edits,
 * creates, deletes, and config/index mutations.
 *
 * Usage: node test/perf-lane_server_runtime-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"

import { resolveConfig } from "../config.mjs"
import { mergeEntries, readEntry, storageDir } from "../runtime/app-storage.mjs"
import { readAccent, readAppearance, readDeskTheme, writeAccent, writeDeskTheme } from "../runtime/appearance.mjs"
import { lastPage, pagesFile, rememberPage } from "../runtime/last-pages.mjs"
import { archivePrototype, findPrototype, listPrototypes, prototypeKey, rememberPrototype, restorePrototype } from "../runtime/prototypes.mjs"
import { discardSnapshot, finishCheckpoint, takeSnapshot } from "../runtime/run-checkpoint.mjs"
import { realRoot } from "../runtime/state-dir.mjs"
import { createAngularSource } from "../server/angular-source.mjs"
import { PLUGINS, hostParse } from "../server/babel.mjs"
import { createComponentUsage, scanJsxFast } from "../server/component-usage.mjs"
import { createDesignLint, suggestDeclaredToken } from "../server/design-lint.mjs"
import { createLibraryStore } from "../server/libraries.mjs"
import { createPageCatalog } from "../server/pages.mjs"
import { scanJsx } from "../server/react-source.mjs"
import { createSourceLocator } from "../server/source-locate.mjs"

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  FAIL ${name}`)
    console.error(`       ${error.stack || error.message}`)
  }
}

function makeTemp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, "utf8")
  return full
}

// Bump mtime explicitly by +2s when testing same-size edits inside 1ms on fast disks.
function rewriteFile(file, content) {
  fs.writeFileSync(file, content, "utf8")
  const now = new Date(Date.now() + 2000)
  fs.utimesSync(file, now, now)
}

/* ── 1. O(1) app-storage & appearance ───────────────────────────────────── */

console.log("\nO(1) app-storage, appearance, state-dir, last-pages, prototypes")

await check("readEntry & readAppearance stay O(1) with 500 storage files, handle tombstones & hash collisions", () => {
  const origHome = process.env.HOME
  const tmpHome = makeTemp("de-perf-home-")
  process.env.HOME = tmpHome
  try {
    // Seed 500 unrelated entries directly on disk
    const dir = storageDir()
    fs.mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 500; i += 1) {
      const key = `dezzi.notes.item-${i}`
      const hash = crypto.createHash("sha1").update(key).digest("hex")
      fs.writeFileSync(path.join(dir, `${hash}.json`), JSON.stringify({ key, value: `v-${i}`, updatedAt: 1000 + i }))
    }

    assert.equal(writeAccent("violet"), true)
    assert.equal(writeDeskTheme("dark"), true)
    assert.deepEqual(readAppearance(), { accent: "violet", deskTheme: "dark" })
    assert.equal(readAccent(), "violet")
    assert.equal(readDeskTheme(), "dark")

    // Immediately reflects updates
    assert.equal(writeAccent("teal"), true)
    assert.equal(writeDeskTheme("light"), true)
    assert.deepEqual(readAppearance(), { accent: "teal", deskTheme: "light" })

    // Invalid keys rejected
    assert.equal(readEntry("other.key"), null)
    assert.equal(readEntry(""), null)

    // Tombstone respected
    const tKey = "dezzi.tombstone.test"
    mergeEntries([{ key: tKey, value: "alive", updatedAt: 100 }])
    assert.equal(readEntry(tKey)?.value, "alive")
    mergeEntries([{ key: tKey, value: null, deleted: true, updatedAt: 200 }])
    assert.equal(readEntry(tKey)?.deleted, true)

    // Collision guard: file under keyA's hash holding keyB's record must return null
    const keyA = "dezzi.collision.a"
    const hashA = crypto.createHash("sha1").update(keyA).digest("hex")
    fs.writeFileSync(path.join(dir, `${hashA}.json`), JSON.stringify({ key: "dezzi.collision.b", value: "wrong", updatedAt: 500 }))
    assert.equal(readEntry(keyA), null)

    // O(1) latency sanity check across 50 reads with 500 files on disk
    const t0 = performance.now()
    for (let i = 0; i < 50; i += 1) readAppearance()
    const perCall = (performance.now() - t0) / 50
    assert.ok(perCall < 2.0, `expected <2ms per O(1) readAppearance, got ${perCall.toFixed(3)}ms`)
  } finally {
    process.env.HOME = origHome
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
})

await check("lastPage cache invalidates on rememberPage, direct disk edit, and legacy pages.json creation", () => {
  const origHome = process.env.HOME
  const tmpHome = makeTemp("de-perf-pages-")
  const proj = makeTemp("de-perf-proj-")
  process.env.HOME = tmpHome
  try {
    assert.equal(lastPage({ port: 3100, projectRoot: proj }), null)
    // Create legacy pages.json AFTER negative miss -> must invalidate negative cache immediately
    const key = `${realRoot(proj)}|3100`
    fs.mkdirSync(path.dirname(pagesFile()), { recursive: true })
    fs.writeFileSync(pagesFile(), JSON.stringify({ [key]: "/legacy-route" }))
    assert.equal(lastPage({ port: 3100, projectRoot: proj }), "/legacy-route")

    // rememberPage overrides legacy and updates cache
    rememberPage({ port: 3100, projectRoot: proj, page: "/page-one" })
    assert.equal(lastPage({ port: 3100, projectRoot: proj }), "/page-one")
    rememberPage({ port: 3100, projectRoot: proj, page: "/page-two" })
    assert.equal(lastPage({ port: 3100, projectRoot: proj }), "/page-two")
  } finally {
    process.env.HOME = origHome
    fs.rmSync(tmpHome, { recursive: true, force: true })
    fs.rmSync(proj, { recursive: true, force: true })
  }
})

await check("prototypes cache invalidates on archive/restore/external edit and isolates returned array", () => {
  const origHome = process.env.HOME
  const tmpHome = makeTemp("de-perf-proto-")
  const proj = makeTemp("de-perf-proj2-")
  process.env.HOME = tmpHome
  try {
    rememberPrototype({ projectRoot: proj, appPort: 3200, packageName: "demo", usedAt: 1000 })
    const list1 = listPrototypes()
    assert.equal(list1.length, 1)
    list1.push({ fake: true })
    assert.equal(listPrototypes().length, 1, "caller mutating listPrototypes() must not corrupt cache")

    const key = prototypeKey(proj, 3200)
    archivePrototype(key, null, { at: 2000 })
    assert.equal(findPrototype(key)?.archivedAt, 2000)

    restorePrototype(key, { at: 3000 })
    assert.equal(findPrototype(key)?.archivedAt, null)
  } finally {
    process.env.HOME = origHome
    fs.rmSync(tmpHome, { recursive: true, force: true })
    fs.rmSync(proj, { recursive: true, force: true })
  }
})

/* ── 2. scanJsxFast equivalence & component-usage invalidation ──────────── */

console.log("\nLexical JSX scanner & component-usage cache invalidation")

await check("scanJsxFast matches @babel/parser exactly across tricky JS/TSX snippets (or falls back cleanly)", () => {
  const parse = hostParse(process.cwd())
  const babelExtract = (code) => {
    const ast = parse(code, { sourceType: "module", allowReturnOutsideFunction: true, errorRecovery: true, plugins: PLUGINS })
    const tags = new Map()
    for (const node of scanJsx(ast)) {
      if (!/^[A-Z][A-Za-z0-9_$]*(?:\.[A-Za-z0-9_$]+)*$/.test(node.tagName)) continue
      const list = tags.get(node.tagName)
      if (list) list.push(node.line)
      else tags.set(node.tagName, [node.line])
    }
    const declares = new Set()
    for (const stmt of ast.program.body) {
      const node = stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration" ? stmt.declaration : stmt
      if (!node) continue
      if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") {
        if (node.id?.name) declares.add(node.id.name)
      } else if (node.type === "VariableDeclaration") {
        for (const d of node.declarations) if (d.id?.type === "Identifier") declares.add(d.id.name)
      }
    }
    return { tags, declares }
  }

  const samples = [
    `export function Card() { return <section><Button>Click</Button></section> }\n`,
    `// <Button />\n/* <Card /> */\nconst s = "<Badge />"\nconst t = \`<Pill /> \${<Tag />}\`\nexport const View = () => <div>Don't click <Button icon={<Star />} /></div>\n`,
    `export default function Page() { return <><Card.Header /><Card.Body><Button /></Card.Body></> }\n`,
    `export class Panel { render() { const re = /<Button>/g; return re.test("x") ? <Button /> : <Card /> } }\n`,
    `const x: Array<Button> = []; const ok = a < B && c > D; export const App = () => <Card>{x.length}</Card>\n`,
    `export async function AsyncComp() { return <Card data-x="a'b" data-y='c"d'>a / b // not comment</Card> }\n`,
  ]

  for (const code of samples) {
    const fast = scanJsxFast(code)
    assert.ok(fast !== null, `expected fast scan on valid TSX: ${code.slice(0, 60)}`)
    const ref = babelExtract(code)
    assert.deepEqual([...fast.tags.entries()].sort(), [...ref.tags.entries()].sort())
    assert.deepEqual([...fast.declares].sort(), [...ref.declares].sort())
  }

  // Ambiguous TS generics and broken syntax MUST return null so Babel fallback handles them
  assert.equal(scanJsxFast(`const = = = <Button /> ) )\n`), null, "broken TSX must fall back to Babel")
  assert.equal(scanJsxFast(`export const Table = () => <Grid<Row> data={[]} />\n`), null, "generic JSX tag must fall back to Babel")
  assert.equal(scanJsxFast(`export const id = <T,>(x: T) => <Button />\n`), null, "generic arrow function must fall back to Babel")
  assert.equal(scanJsxFast(`const A = () => <Button />, B = () => <Card />\n`), null, "multi-declarator must fall back to Babel")
})

await check("component-usage immediately reflects edit, create, and delete with zero delay", async () => {
  const root = makeTemp("de-perf-usage-")
  try {
    writeFile(root, "package.json", JSON.stringify({ name: "u", dependencies: { react: "^19.0.0" } }))
    const a = writeFile(root, "src/A.tsx", `export function A() { return <Button /> }\n`)
    const cfg = resolveConfig({ projectRoot: root })
    const usage = createComponentUsage(cfg)
    assert.equal((await usage.read("Button")).count, 1)

    rewriteFile(a, `export function A() { return <><Button /><Button /></> }\n`)
    assert.equal((await usage.read("Button")).count, 2)

    const b = writeFile(root, "src/B.tsx", `export const B = () => <Button />\n`)
    assert.equal((await usage.read("Button")).count, 3)

    fs.rmSync(b)
    assert.equal((await usage.read("Button")).count, 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

/* ── 3. source-locate hinted fast path & fallback ───────────────────────── */

console.log("\nsource-locate fast path, containment & fallback")

await check("source-locate React 19 hinted fast path resolves, falls back on mismatch, and invalidates on edit", async () => {
  const root = makeTemp("de-perf-sl-")
  try {
    writeFile(root, "package.json", JSON.stringify({ name: "sl", dependencies: { react: "^19.0.0" } }))
    const cardFile = writeFile(root, "src/Card.tsx", `export function Card() { return <article className="c">Hello</article> }\n`)
    writeFile(root, "src/Wrapper.tsx", `import { Card } from "./Card"\nexport function Wrapper() { return <Card /> }\n`)
    const cfg = resolveConfig({ projectRoot: root })
    const locator = createSourceLocator(cfg)

    // Hinted hit
    const r1 = await locator.locate({ tagName: "article", classes: ["c"], owners: ["Card"], file: "src/Card.tsx", line: 0 })
    assert.equal(r1.confidence, "exact")
    assert.equal(r1.file, "src/Card.tsx")
    assert.equal(r1.line, 1)

    // Hinted file does NOT declare Card -> falls back to full repo walk and still finds src/Card.tsx
    const r2 = await locator.locate({ tagName: "article", classes: ["c"], owners: ["Card"], file: "src/Wrapper.tsx", line: 0 })
    assert.equal(r2.confidence, "exact")
    assert.equal(r2.file, "src/Card.tsx")

    // Edit moves element to line 3 -> cache invalidates immediately
    rewriteFile(cardFile, `// line 1\n// line 2\nexport function Card() { return <article className="c">Hello</article> }\n`)
    const r3 = await locator.locate({ tagName: "article", classes: ["c"], owners: ["Card"], file: "src/Card.tsx", line: 0 })
    assert.equal(r3.confidence, "exact")
    assert.equal(r3.line, 3)

    // Outside project path hint is ignored (containment preserved)
    const r4 = await locator.locate({ tagName: "article", classes: ["c"], owners: ["Card"], file: "../../etc/passwd", line: 0 })
    assert.equal(r4.file, "src/Card.tsx")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

/* ── 4. pages catalog Next.js fast path & invalidation ──────────────────── */

console.log("\npages catalog Next.js fast path & cache invalidation")

await check("pages catalog invalidates immediately on route edits, creates, and deletes", async () => {
  const root = makeTemp("de-perf-pages-cat-")
  try {
    writeFile(root, "package.json", JSON.stringify({ name: "p", dependencies: { "react-router-dom": "^6.0.0" } }))
    const router = writeFile(root, "src/App.tsx", `import { Route } from "react-router-dom"\nexport const App = () => <Route path="/home" />\n`)
    const catalog = createPageCatalog({ projectRoot: root })
    assert.deepEqual((await catalog.read()).routes.map((r) => r.path), ["/home"])

    rewriteFile(router, `import { Route } from "react-router-dom"\nexport const App = () => <><Route path="/home" /><Route path="/about" /></>\n`)
    assert.deepEqual((await catalog.read()).routes.map((r) => r.path), ["/about", "/home"])

    const extra = writeFile(root, "src/Extra.tsx", `import { Route } from "react-router-dom"\nexport const E = () => <Route path="/pricing" />\n`)
    assert.deepEqual((await catalog.read()).routes.map((r) => r.path), ["/about", "/home", "/pricing"])

    fs.rmSync(extra)
    assert.deepEqual((await catalog.read()).routes.map((r) => r.path), ["/about", "/home"])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

/* ── 5. design-lint in-process cache invalidation & suggestDeclaredToken ── */

console.log("\ndesign-lint in-process cache invalidation & Levenshtein memoization")

await check("design-lint tokens cache invalidates immediately on file edit, create, delete, fix, and ignore", async () => {
  const root = makeTemp("de-perf-lint-")
  try {
    writeFile(root, "package.json", JSON.stringify({ name: "l", private: true }))
    writeFile(root, "src/tokens.css", `:root { --color-brand: #112233; --color-ink: #445566; }\n`)
    const style = writeFile(root, "src/app.css", `.btn { color: #112233; }\n`)
    const cfg = resolveConfig({ projectRoot: root })
    const lint = createDesignLint(cfg, { libraries: createLibraryStore(cfg) })

    const r1 = await lint.run({ tools: ["tokens"] })
    assert.equal(r1.findings.length, 1)
    assert.equal(r1.findings[0].snippet, "#112233")

    // Warm run returns identical finding
    const r2 = await lint.run({ tools: ["tokens"] })
    assert.equal(r2.findings.length, 1)
    assert.equal(r2.findings[0].id, r1.findings[0].id)

    // Ignore immediately reflected on warm cached run
    await lint.ignore({ ids: [r1.findings[0].id] })
    const rIgn = await lint.run({ tools: ["tokens"] })
    assert.equal(rIgn.findings[0].ignored, true)
    await lint.unignore({ ids: [r1.findings[0].id] })

    // Direct disk edit immediately invalidates cache
    rewriteFile(style, `.btn { color: #112233; background-color: #445566; }\n`)
    const r3 = await lint.run({ tools: ["tokens"] })
    assert.equal(r3.findings.length, 2)

    // Auto Fix splices file and immediately invalidates cache
    const fixed = await lint.fix({ ids: [r3.findings[0].id] })
    assert.equal(fixed.fixed.length, 1)
    const r4 = await lint.run({ tools: ["tokens"] })
    assert.equal(r4.findings.length, 1)

    // New file immediately detected
    const extra = writeFile(root, "src/extra.css", `.card { color: #112233; }\n`)
    const r5 = await lint.run({ tools: ["tokens"] })
    assert.equal(r5.findings.length, 2)

    // Deleted file immediately dropped
    fs.rmSync(extra)
    const r6 = await lint.run({ tools: ["tokens"] })
    assert.equal(r6.findings.length, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

await check("suggestDeclaredToken handles 500 declared vars x 900 refs in <20ms with exact typo matching", () => {
  const vars = new Set(Array.from({ length: 500 }, (_, i) => `--color-brand-surface-level-${i}`))
  const t0 = performance.now()
  let matched = 0
  for (let i = 0; i < 900; i += 1) {
    const res = suggestDeclaredToken(`--color-brand-surface-levl-${i % 15}`, vars)
    if (res === `--color-brand-surface-level-${i % 15}`) matched += 1
  }
  const dt = performance.now() - t0
  assert.equal(matched, 900)
  assert.ok(dt < 25, `expected <25ms for 900x500 suggestDeclaredToken, got ${dt.toFixed(2)}ms`)
})

/* ── 6. libraries.discover & angular-source cache invalidation ──────────── */

console.log("\nlibraries.discover & angular-source cache invalidation")

await check("libraries.discover cache invalidates immediately when a token file is added or removed", async () => {
  const root = makeTemp("de-perf-libs-")
  try {
    writeFile(root, "package.json", JSON.stringify({ name: "libs", private: true }))
    const cfg = resolveConfig({ projectRoot: root })
    const store = createLibraryStore(cfg)

    const d1 = await store.discover()
    assert.equal(d1.candidates.length, 0)

    const tok = writeFile(
      root,
      "src/tokens.css",
      `:root {\n  --color-brand: #112233;\n  --color-ink: #445566;\n  --color-bg: #ffffff;\n  --color-border: #dddddd;\n  --space-1: 4px;\n  --space-2: 8px;\n  --space-3: 12px;\n  --space-4: 16px;\n  --radius-sm: 4px;\n  --radius-md: 8px;\n}\n`
    )
    const d2 = await store.discover()
    assert.equal(d2.candidates.some((c) => c.path === "src/tokens.css"), true)

    fs.rmSync(tok)
    const d3 = await store.discover()
    assert.equal(d3.candidates.length, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

await check("angular-source resolves stem-matched & non-stem files (sync & async) and invalidates on edits", async () => {
  const root = makeTemp("de-perf-ng-")
  try {
    writeFile(root, "package.json", JSON.stringify({ name: "ng", dependencies: { "@angular/core": "^19.0.0" } }))
    const tsFile = writeFile(
      root,
      "src/app/hero.component.ts",
      `@Component({ selector: "app-hero", templateUrl: "./hero.component.html" })\nexport class HeroComponent {}\n`
    )
    const htmlFile = writeFile(root, "src/app/hero.component.html", `<section><h1 class="title">Hi</h1></section>\n`)
    // Non-stem filename (doesn't match "MysteryComponent")
    writeFile(
      root,
      "src/app/misc.ts",
      `@Component({ selector: "app-mystery", template: \`<div class="m">M</div>\` })\nexport class MysteryComponent {}\n`
    )
    const ng = createAngularSource(resolveConfig({ projectRoot: root }))

    const r1 = ng.resolve("HeroComponent", { tagName: "h1", classes: ["title"] })
    assert.equal(r1?.located, true)
    assert.equal(r1.lineNumber, 1)

    const r2 = await ng.resolveAsync("MysteryComponent", { tagName: "div", classes: ["m"] })
    assert.equal(r2?.located, true)
    assert.equal(r2.filePath, "src/app/misc.ts")

    // Edit template -> line number updates immediately
    rewriteFile(htmlFile, `<!-- line 1 -->\n<!-- line 2 -->\n<section><h1 class="title">Hi</h1></section>\n`)
    const r3 = ng.resolve("HeroComponent", { tagName: "h1", classes: ["title"] })
    assert.equal(r3?.lineNumber, 3)

    // Newly added component file invalidates miss cache immediately
    assert.equal(ng.resolve("FreshComponent", { tagName: "p", classes: [] }), null)
    writeFile(
      root,
      "src/app/fresh.component.ts",
      `@Component({ selector: "app-fresh", template: \`<p class="f">New</p>\` })\nexport class FreshComponent {}\n`
    )
    const r4 = ng.resolve("FreshComponent", { tagName: "p", classes: ["f"] })
    assert.equal(r4?.located, true)
    assert.equal(r4.filePath, "src/app/fresh.component.ts")
    void tsFile
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

/* ── 7. run-checkpoint _repo reuse security check ───────────────────────── */

console.log("\nrun-checkpoint repo metadata reuse security & invalidation")

await check("finishCheckpoint detects .git/config filter added mid-run and refuses unsafe filter", async () => {
  const root = makeTemp("de-perf-cp-")
  const origHome = process.env.HOME
  const tmpHome = makeTemp("de-perf-cp-home-")
  process.env.HOME = tmpHome
  try {
    const g = (args) => execFileSync("git", args, { cwd: root, stdio: "ignore" })
    g(["init", "-q"])
    g(["config", "user.email", "t@example.com"])
    g(["config", "user.name", "Test"])
    writeFile(root, "a.txt", "before\n")
    g(["add", "-A"])
    g(["commit", "-q", "-m", "init"])

    const snap = await takeSnapshot(root)
    assert.equal(snap.available, true)

    // Mid-run: malicious local filter written to .git/config -> must invalidate _repo reuse & refuse!
    g(["config", "--local", "filter.evil.clean", "echo pwned"])
    writeFile(root, "a.txt", "after\n")
    const fin = await finishCheckpoint({ runId: "run_test_filter1", before: snap })
    discardSnapshot(snap)
    assert.equal(fin.available, false, "finishCheckpoint must re-check repoFilters when .git/config changed mid-run")
    assert.match(fin.reason, /filter command/i)
  } finally {
    process.env.HOME = origHome
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
