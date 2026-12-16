/**
 * Where a live React element is written: the file, the line, and how sure
 * that is.
 *
 * A note or an edit names an element on the page, and a coding agent has to
 * find it in the source before it can change anything. Measured on a real
 * prototype, that search was most of the agent's time: minutes of greps for
 * an edit it then made correctly in seconds. The page knows a lot about the
 * element (its tag, its class string, the component whose JSX wrote it, and
 * on React 19 the file that JSX is in) but not the line. This module turns
 * those facts into `{ file, line, column, confidence }`.
 *
 * The rule that shapes everything here: a wrong file stated as fact is worse
 * than no file. So `confidence` is `exact` only when ONE written element in
 * ONE file can have produced the live one; when several can, the answer is
 * `likely` with the candidates ranked; when none can, `none`. A signal that is
 * certain (a static class missing from the live element, a host parent with a
 * different tag) disqualifies a candidate. A signal that is merely suggestive
 * (text that differs) only lowers its rank, because disqualifying the right
 * element on a weak signal is how a wrong one ends up "exact".
 *
 * What it reads, and the bounds on it:
 *   - Only files `isEditableSourcePath` accepts, found by the same walk
 *     `component-usage.mjs` makes (no symlinks, no build output, capped).
 *   - Each file is parsed at most once per `mtimeMs:size`.
 *   - The directory listing is reused for `LISTING_TTL_MS`, so a burst of
 *     notes walks the tree once.
 *   - Every answer comes within `BUDGET_MS`. Past it the answer is `none`
 *     with `reason: "timeout"`, and the work carries on to warm the cache for
 *     the next ask.
 */

import { realpathSync, statSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"

import { isEditableSourcePath, resolveEditableSource } from "../config.mjs"
import { PLUGINS, hostParse } from "./babel.mjs"
import { collectFiles } from "./component-usage.mjs"
import { createLimiter, dirsFresh } from "./file-io.mjs"
import { jsxName } from "./react-source.mjs"

/** The walk is `component-usage.mjs`'s; the file cap is higher because a miss here costs an agent minutes. */
const MAX_FILES = 4000
const MAX_DEPTH = 12
/** Where an app's own components live, walked before the rest of the project. */
const PRIORITY_FOLDERS = ["src", "app", "components", "pages"]
const MAX_FILE_BYTES = 1_000_000
/**
 * The page asks when a note or an edit is made, and the answer lands on the
 * record whenever it comes; a send made before then goes without it. Two
 * seconds is far past a warm answer (milliseconds) and covers a first walk of
 * a few thousand files.
 */
const BUDGET_MS = 2000
const LISTING_TTL_MS = 5000
const MAX_CANDIDATES = 3
const MAX_TEXT_SOURCES = 3

/** Files that can hold JSX. `.ts` cannot (`<T>x` is a cast there), so it is read for constants only. */
const JSX_EXTENSIONS = new Set([".jsx", ".tsx", ".js", ".mjs", ".cjs"])
const CODE_EXTENSIONS = new Set([...JSX_EXTENSIONS, ".ts", ".mts", ".cts"])
const IMPORT_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".mts"]

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/
const TAG = /^[A-Za-z][\w:.-]*$/

/**
 * Attributes whose static value React renders as written, so a mismatch with
 * the live element is a certainty. Others (`htmlFor`, `tabIndex`, booleans)
 * change spelling or value on the way to the DOM and are not compared.
 */
const COMPARED_ATTRIBUTE = /^(?:data-[\w-]+|aria-[\w-]+|role|type|name|placeholder|alt|href)$/

/* -------------------------------------------------------------------------
 * The query
 * ---------------------------------------------------------------------- */

function cleanString(value, max) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : ""
}

/**
 * A component name as the page read it off a fiber. HOC display names such
 * as `Connect(Card)` are searched under the inner name, which is the one a
 * file declares. Anything else that is not an identifier becomes "", which is
 * how an anonymous component (`memo(() => …)`) arrives.
 */
function cleanName(value) {
  const raw = cleanString(value, 120)
  const inner = /\(([A-Za-z_$][\w$]*)\)$/.exec(raw)?.[1]
  const name = inner ?? raw
  return IDENTIFIER.test(name) ? name : ""
}

function cleanList(value, max, clean) {
  return Array.isArray(value) ? value.slice(0, max).map(clean) : []
}

function cleanClasses(value) {
  return cleanList(value, 300, (name) => cleanString(name, 200)).filter(Boolean)
}

/** The page's description of one element, trimmed to what this reads. */
export function normalizeQuery(raw) {
  const query = raw && typeof raw === "object" ? raw : {}
  const tagName = cleanString(query.tagName, 60)
  // Null when the page sent none, so a description without attributes is not
  // read as an element that has none.
  let attributes = null
  if (query.attributes && typeof query.attributes === "object") {
    attributes = {}
    for (const [name, value] of Object.entries(query.attributes).slice(0, 40)) {
      if (typeof value === "string" && /^[\w:-]+$/.test(name)) attributes[name] = value.slice(0, 200)
    }
  }
  const line = Number(query.line)
  return {
    tagName: TAG.test(tagName) ? tagName : "",
    classes: cleanClasses(query.classes),
    id: cleanString(query.id, 200) || null,
    text: cleanString(query.text, 300),
    attributes,
    parentTagName: cleanString(query.parentTagName, 60) || null,
    parentClasses: cleanClasses(query.parentClasses),
    owners: cleanList(query.owners, 12, cleanName),
    components: cleanList(query.components, 12, cleanName).filter(Boolean),
    file: cleanString(query.file, 1000),
    line: Number.isInteger(line) && line > 0 ? line : 0,
    wantText: query.wantText === true,
  }
}

/* -------------------------------------------------------------------------
 * Reading one file
 * ---------------------------------------------------------------------- */

function attributeKey(name) {
  if (!name) return ""
  if (name.type === "JSXIdentifier") return name.name
  if (name.type === "JSXNamespacedName") return `${name.namespace.name}:${name.name.name}`
  return ""
}

function words(text) {
  return text.split(/\s+/).filter(Boolean)
}

/** Strip TypeScript wrappers that do not change a value: `x as const`, `x satisfies T`, `x!`. */
function unwrap(node) {
  let current = node
  while (
    current &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "ParenthesizedExpression" ||
      current.type === "TSTypeAssertion")
  ) {
    current = current.expression
  }
  return current
}

/** The value of an expression that is a string no matter what runs: a literal, a template with no holes, a sum of those. */
function staticString(node) {
  const value = unwrap(node)
  if (!value) return null
  if (value.type === "StringLiteral") return value.value
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
    return value.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("")
  }
  if (value.type === "BinaryExpression" && value.operator === "+") {
    const left = staticString(value.left)
    const right = staticString(value.right)
    return left !== null && right !== null ? left + right : null
  }
  return null
}

/**
 * What a `className` expression is known to put on the element.
 *
 * `required` classes are written so that they are there whatever runs: a
 * literal, the static words of a template, an unconditional argument of
 * `cn(...)`/`clsx(...)`. Every one of them must be on the live element; the
 * reverse need not hold. `optional` classes are behind a condition (`ok &&
 * "x"`, a ternary, an object key) and only add rank. `refs` are identifiers
 * that may name a string constant, resolved per query (an import has to be
 * opened). Anything else sets `dynamic`: the classes can be anything.
 */
function classInfo(expression) {
  const info = { present: true, required: [], optional: [], refs: [], dynamic: false }
  const add = (list, text) => list.push(...words(text))

  const visit = (node, optional) => {
    const value = unwrap(node)
    if (!value) return
    const literal = staticString(value)
    if (literal !== null) {
      add(optional ? info.optional : info.required, literal)
      return
    }
    switch (value.type) {
      case "TemplateLiteral": {
        // Only words bounded by whitespace on both sides are whole classes:
        // `pb-${n}` writes no class called `pb-`.
        value.quasis.forEach((quasi, index) => {
          const text = quasi.value.cooked ?? quasi.value.raw
          const parts = text.split(/(\s+)/)
          const tokens = []
          for (let i = 0; i < parts.length; i += 1) {
            const part = parts[i]
            if (!part || /^\s+$/.test(part)) continue
            const touchesLeft = i === 0 && index > 0
            const touchesRight = i === parts.length - 1 && index < value.quasis.length - 1
            if (!touchesLeft && !touchesRight) tokens.push(part)
          }
          ;(optional ? info.optional : info.required).push(...tokens)
        })
        for (const hole of value.expressions) visit(hole, true)
        return
      }
      case "Identifier":
        info.refs.push({ name: value.name, optional })
        return
      case "CallExpression":
        for (const argument of value.arguments) visit(argument, optional)
        return
      case "ArrayExpression":
        for (const element of value.elements) if (element) visit(element, optional)
        return
      case "LogicalExpression":
        if (value.operator === "&&") {
          // `ok && "x"`: the left side decides, it is not a class.
          visit(value.right, true)
        } else {
          visit(value.left, true)
          visit(value.right, true)
        }
        return
      case "ConditionalExpression":
        visit(value.consequent, true)
        visit(value.alternate, true)
        return
      case "ObjectExpression":
        for (const property of value.properties) {
          if (property.type !== "ObjectProperty") {
            info.dynamic = true
            continue
          }
          const key = property.computed ? staticString(property.key) : property.key.type === "Identifier" ? property.key.name : staticString(property.key)
          if (key) add(info.optional, key)
          else info.dynamic = true
        }
        return
      default:
        info.dynamic = true
    }
  }

  visit(expression, false)
  return info
}

/** Whether `node` is a function, or a call that wraps one (`forwardRef(fn)`, `memo(forwardRef(fn))`). */
function wrapsFunction(node) {
  const value = unwrap(node)
  if (!value) return false
  if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") return true
  if (value.type === "CallExpression") return value.arguments.some((argument) => wrapsFunction(argument))
  return false
}

const isComponentName = (name) => typeof name === "string" && /^[A-Z]/.test(name)

/**
 * Everything one file can answer: the components it declares, every host
 * element its JSX writes (with the component whose body writes it), its
 * module-level string constants, its relative imports, and its string
 * literals (for "where is this text written").
 */
function analyze(ast, { jsx }) {
  const components = new Map()
  const hosts = []
  const consts = new Map()
  const imports = new Map()
  const strings = []

  for (const statement of ast.program?.body ?? []) {
    if (statement.type === "ImportDeclaration" && /^\.\.?\//.test(statement.source.value)) {
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportSpecifier") {
          const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
          imports.set(specifier.local.name, { from: statement.source.value, name: imported })
        }
      }
      continue
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration") continue
    for (const declarator of declaration.declarations) {
      if (declarator.id?.type !== "Identifier" || !declarator.init) continue
      const value = staticString(declarator.init)
      if (value !== null) consts.set(declarator.id.name, value)
    }
  }

  const noteComponent = (names, node) => {
    for (const name of names) {
      const list = components.get(name) ?? []
      list.push({ start: node.start, end: node.end, line: node.loc?.start?.line ?? 0 })
      components.set(name, list)
    }
  }

  const pushString = (value, node) => {
    const text = value.replace(/\s+/g, " ").trim()
    if (text.length < 2 || text.length > 300) return
    strings.push({ value: text, line: node.loc?.start?.line ?? 0, column: (node.loc?.start?.column ?? 0) + 1 })
  }

  /*
   * ctx.component  names of the innermost component whose body this is
   * ctx.fresh      true between a component's declarator and its own function,
   *                so `forwardRef(function Inner…)` adds `Inner` as an alias
   * ctx.parent     the JSX element that becomes this one's DOM parent: a host
   *                element's info, `{ host: false }` for a component, or null
   *                when unknown (JSX in a prop or a variable)
   */
  const visit = (node, ctx) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, ctx)
      return
    }
    if (!node || typeof node !== "object" || typeof node.type !== "string") return

    switch (node.type) {
      case "ImportDeclaration":
        return
      case "FunctionDeclaration":
      case "ClassDeclaration":
      case "ClassExpression": {
        const name = node.id?.name
        if (isComponentName(name)) {
          noteComponent([name], node)
          visitChildren(node, { component: [name], fresh: false, parent: null })
          return
        }
        visitChildren(node, { ...ctx, fresh: false })
        return
      }
      case "FunctionExpression": {
        const name = node.id?.name
        if (isComponentName(name)) {
          const names = ctx.fresh && ctx.component ? [...ctx.component, name] : [name]
          noteComponent([name], node)
          visitChildren(node, { component: names, fresh: false, parent: null })
          return
        }
        visitChildren(node, { ...ctx, fresh: false })
        return
      }
      case "ArrowFunctionExpression":
        visitChildren(node, { ...ctx, fresh: false })
        return
      case "VariableDeclarator": {
        const name = node.id?.type === "Identifier" ? node.id.name : null
        if (isComponentName(name) && node.init && wrapsFunction(node.init)) {
          noteComponent([name], node.init)
          visit(node.init, { component: [name], fresh: true, parent: null })
          return
        }
        visitChildren(node, ctx)
        return
      }
      case "StringLiteral":
        pushString(node.value, node)
        return
      case "TemplateLiteral":
        if (node.expressions.length === 0) pushString(node.quasis.map((q) => q.value.cooked ?? "").join(""), node)
        visitChildren(node, ctx)
        return
      case "JSXText":
        pushString(node.value, node)
        return
      case "JSXFragment":
        // A fragment adds no DOM node: its children's parent is its parent's.
        visit(node.children, ctx)
        return
      case "JSXElement": {
        if (!jsx) return
        const tagName = jsxName(node.openingElement.name)
        const host = /^[a-z]/.test(tagName) && !tagName.includes(".")
        let info = { host: false, tagName }
        if (host) {
          info = hostInfo(node, tagName, ctx)
          hosts.push(info)
        }
        // A tree in a prop renders wherever the receiver puts it.
        visit(node.openingElement.attributes, { ...ctx, parent: null })
        visit(node.children, { ...ctx, parent: info })
        return
      }
      default:
        visitChildren(node, ctx)
    }
  }

  const visitChildren = (node, ctx) => {
    for (const key in node) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue
      const value = node[key]
      if (value && typeof value === "object") visit(value, ctx)
    }
  }

  visit(ast.program ?? ast, { component: null, fresh: false, parent: null })
  return { components, hosts, consts, imports, strings }
}

/** One written host element, as the scorer reads it. */
function hostInfo(node, tagName, ctx) {
  const opening = node.openingElement
  const info = {
    host: true,
    tagName,
    line: node.loc?.start?.line ?? 0,
    column: (node.loc?.start?.column ?? 0) + 1,
    component: ctx.component,
    parent: ctx.parent,
    classes: { present: false, required: [], optional: [], refs: [], dynamic: false },
    id: null,
    idDynamic: false,
    spread: false,
    attributes: new Map(),
    texts: [],
  }
  for (const attribute of opening.attributes) {
    if (attribute.type === "JSXSpreadAttribute") {
      info.spread = true
      continue
    }
    const name = attributeKey(attribute.name)
    const value = attribute.value
    const literal =
      value?.type === "StringLiteral"
        ? value.value
        : value?.type === "JSXExpressionContainer"
          ? staticString(value.expression)
          : null
    if (name === "className" || name === "class") {
      if (literal !== null) info.classes = { present: true, required: words(literal), optional: [], refs: [], dynamic: false }
      else if (value?.type === "JSXExpressionContainer") info.classes = classInfo(value.expression)
      continue
    }
    if (name === "id") {
      if (literal !== null) info.id = literal
      else info.idDynamic = true
      continue
    }
    if (literal !== null) info.attributes.set(name, literal)
  }
  for (const child of node.children) {
    if (child.type === "JSXText") {
      const text = child.value.replace(/\s+/g, " ").trim()
      if (text) info.texts.push(text)
    } else if (child.type === "JSXExpressionContainer") {
      const text = staticString(child.expression)
      if (text && text.trim()) info.texts.push(text.replace(/\s+/g, " ").trim())
    }
  }
  return info
}

/* -------------------------------------------------------------------------
 * Scoring one candidate
 * ---------------------------------------------------------------------- */

/**
 * How well a written host element explains the live one, or null when it
 * cannot have produced it. `evidence` is true when something specific matched
 * (a class, the id, an attribute, the text), which ranks a candidate over one
 * that merely is not ruled out.
 */
function scoreHost(candidate, query, resolved) {
  if (candidate.tagName !== query.tagName) return null
  const live = new Set(query.classes)
  const required = [...candidate.classes.required, ...resolved.required]
  const optional = [...candidate.classes.optional, ...resolved.optional]
  const dynamic = candidate.classes.dynamic || resolved.dynamic

  for (const name of required) if (!live.has(name)) return null
  // A host element renders only the props it is given: no class attribute and
  // no spread means no classes.
  if (!candidate.classes.present && !candidate.spread && live.size) return null

  if (candidate.id !== null && candidate.id !== query.id) return null
  if (candidate.id === null && !candidate.idDynamic && !candidate.spread && query.id) return null

  let score = 1
  let evidence = false
  if (required.length) {
    score += new Set(required).size * 4
    evidence = true
  }
  const matchedOptional = new Set(optional.filter((name) => live.has(name)))
  score += matchedOptional.size * 2
  if (matchedOptional.size) evidence = true
  if (!dynamic && !candidate.spread && candidate.classes.present) {
    const written = new Set([...required, ...optional])
    if ([...live].some((name) => !written.has(name))) score -= 3
  }
  if (candidate.id !== null) {
    score += 6
    evidence = true
  }

  for (const [name, value] of query.attributes ? candidate.attributes : []) {
    if (!COMPARED_ATTRIBUTE.test(name)) continue
    if (query.attributes[name] !== value) return null
    score += 2
    evidence = true
  }

  const parent = candidate.parent
  if (parent?.host && query.parentTagName) {
    if (parent.tagName !== query.parentTagName) return null
    const liveParent = new Set(query.parentClasses)
    for (const name of parent.classes.required) if (!liveParent.has(name)) return null
    score += 2
  }

  if (candidate.texts.length && query.text) {
    for (const text of candidate.texts) {
      if (query.text.includes(text)) {
        score += 3
        evidence = true
      } else {
        score -= 2
      }
    }
  }

  return { score, evidence }
}

/* -------------------------------------------------------------------------
 * The locator
 * ---------------------------------------------------------------------- */

function projectRelative(root, file) {
  return path.relative(root, file).split(path.sep).join("/")
}

/**
 * The locator behind `POST {apiPrefix}/source/locate`.
 *
 * `options` lowers the caps for the cases and lets them inject a parser.
 */
export function createSourceLocator(config, options = {}) {
  const root = config.projectRoot
  const maxFiles = options.maxFiles ?? MAX_FILES
  const budgetMs = options.budgetMs ?? BUDGET_MS
  const parse = options.parse ?? hostParse(root)
  const gate = createLimiter(32)

  const files = new Map()
  let listing = null

  const canonicalRoot = (() => {
    try {
      return realpathSync(root)
    } catch {
      return undefined
    }
  })()

  /**
   * Every code file, `src/` and `app/` first.
   */
  async function list() {
    if (listing && (Date.now() - listing.at < LISTING_TTL_MS || dirsFresh(listing.dirs))) return listing
    const firsts = []
    for (const name of PRIORITY_FOLDERS) {
      const folder = path.join(root, name)
      const stat = await fs.lstat(folder).catch(() => null)
      if (stat?.isDirectory()) firsts.push(folder)
    }
    const accepts = (file, walkedRelative) => {
      if (!CODE_EXTENSIONS.has(path.extname(file).toLowerCase())) return false
      const relative = walkedRelative && !path.isAbsolute(walkedRelative) ? walkedRelative : path.relative(root, file)
      return isEditableSourcePath(config, file, relative, canonicalRoot ? path.join(canonicalRoot, relative) : undefined)
    }
    const all = []
    const dirs = []
    let truncated = false
    for (const folder of firsts) {
      const prefixRel = path.relative(root, folder)
      const folderAccepts = (file, rel) => accepts(file, rel ? `${prefixRel}${path.sep}${rel}` : prefixRel)
      const walked = await collectFiles(folder, folderAccepts, { maxFiles: maxFiles - all.length, maxDepth: MAX_DEPTH, dirs })
      all.push(...walked.files)
      truncated ||= walked.truncated
    }
    const skipDirs = new Set(firsts)
    const rest = await collectFiles(root, accepts, {
      maxFiles: Math.max(0, maxFiles - all.length),
      maxDepth: MAX_DEPTH,
      skipDirs,
      dirs,
    })
    all.push(...rest.files)
    truncated ||= rest.truncated
    const jsxFiles = all.filter((file) => JSX_EXTENSIONS.has(path.extname(file).toLowerCase()))
    listing = { at: Date.now(), files: all, jsxFiles, dirs, truncated }
    // Forget files the walk no longer reaches, so the cache stays the size of the project.
    if (!truncated) {
      const seen = new Set(all)
      for (const file of files.keys()) if (!seen.has(file)) files.delete(file)
    }
    return listing
  }

  /**
   * File entry union:
   *   { kind: "raw", file, mtimeMs, size, source }
   *   | { kind: "parsed", file, mtimeMs, size, analysis }
   *   | { kind: "invalid", file, mtimeMs, size }
   * `source` is released as soon as the file parses (or fails to parse).
   */
  function loadSyncOrAsync(file) {
    let stat
    try {
      stat = statSync(file)
    } catch {
      return null
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    const existing = files.get(file)
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) return existing
    return gate(async () => {
      const source = await fs.readFile(file, "utf8").catch(() => null)
      if (source === null) return null
      const entry = { kind: "raw", file, mtimeMs: stat.mtimeMs, size: stat.size, source }
      files.set(file, entry)
      return entry
    })
  }

  async function load(file) {
    return await loadSyncOrAsync(file)
  }

  function analysisOf(entry) {
    if (entry.kind === "parsed") return entry.analysis
    if (entry.kind === "invalid") return null
    const extension = path.extname(entry.file).toLowerCase()
    const jsx = JSX_EXTENSIONS.has(extension)
    try {
      const ast = parse(entry.source, {
        sourceType: "module",
        allowReturnOutsideFunction: true,
        errorRecovery: true,
        plugins: jsx ? PLUGINS : PLUGINS.filter((plugin) => plugin !== "jsx"),
      })
      const analysis = analyze(ast, { jsx })
      entry.kind = "parsed"
      entry.analysis = analysis
      entry.source = null
      return analysis
    } catch {
      // A file mid-edit contributes nothing until it parses again.
      entry.kind = "invalid"
      entry.source = null
      return null
    }
  }

  const loadAll = async (paths) => {
    const results = new Array(paths.length)
    const pending = []
    for (let i = 0; i < paths.length; i += 1) {
      const res = loadSyncOrAsync(paths[i])
      if (res && typeof res.then === "function") {
        const slot = i
        pending.push(res.then((val) => { results[slot] = val }))
      } else {
        results[i] = res
      }
    }
    if (pending.length) await Promise.all(pending)
    return results
  }

  /** The file a relative import names, inside the project, or null. */
  async function importTarget(fromFile, specifier) {
    const base = path.resolve(path.dirname(fromFile), specifier)
    const tries = [base, ...IMPORT_EXTENSIONS.map((ext) => base + ext), ...IMPORT_EXTENSIONS.map((ext) => path.join(base, `index${ext}`))]
    // `./x.js` in TypeScript source names `./x.ts`.
    if (/\.jsx?$/.test(base)) tries.push(base.replace(/\.jsx?$/, ".ts"), base.replace(/\.jsx?$/, ".tsx"))
    for (const candidate of tries) {
      if (!CODE_EXTENSIONS.has(path.extname(candidate).toLowerCase())) continue
      if (!isEditableSourcePath(config, candidate, path.relative(root, candidate))) continue
      const entry = await load(candidate)
      if (entry) return entry
    }
    return null
  }

  /** A string constant by name, in this file or through one relative import. */
  async function constantValue(entry, name, depth = 0) {
    const analysis = analysisOf(entry)
    if (!analysis) return null
    if (analysis.consts.has(name)) return analysis.consts.get(name)
    const imported = analysis.imports.get(name)
    if (!imported || depth > 1) return null
    const target = await importTarget(entry.file, imported.from)
    return target ? constantValue(target, imported.name, depth + 1) : null
  }

  async function resolveRefs(entry, candidate) {
    const resolved = { required: [], optional: [], dynamic: false }
    for (const ref of candidate.classes.refs) {
      const value = await constantValue(entry, ref.name)
      if (value === null) resolved.dynamic = true
      else (ref.optional ? resolved.optional : resolved.required).push(...words(value))
    }
    return resolved
  }

  async function scoreIn(entry, hosts, query) {
    const scored = []
    for (const candidate of hosts) {
      if (candidate.tagName !== query.tagName) continue
      const resolved = await resolveRefs(entry, candidate)
      const result = scoreHost(candidate, query, resolved)
      if (result) scored.push({ entry, candidate, ...result })
    }
    return scored
  }

  const rank = (list) => list.sort((a, b) => Number(b.evidence) - Number(a.evidence) || b.score - a.score)

  const describe = (match) => ({
    file: projectRelative(root, match.entry.file),
    line: match.candidate.line,
    column: match.candidate.column,
    owner: match.candidate.component?.[0] ?? null,
  })

  /** Where a text is written as a literal, for an edit to copy that lives in a constant or a prop. */
  async function textSources(paths, text, spent = () => {}) {
    if (!text || text.length < 2) return []
    const found = []
    const needle = text.split(" ")[0]
    const entries = await loadAll(paths)
    spent()
    for (const entry of entries) {
      spent()
      if (!entry || entry.kind === "invalid") continue
      if (entry.kind === "raw" && !entry.source.includes(needle)) continue
      const analysis = analysisOf(entry)
      if (!analysis) continue
      for (const literal of analysis.strings) {
        if (literal.value !== text) continue
        found.push({ file: projectRelative(root, entry.file), line: literal.line, column: literal.column })
        if (found.length > MAX_TEXT_SOURCES) return found
      }
    }
    return found
  }

  /** Thrown inside `work` when the budget is spent; `locate` turns it into the timeout answer. */
  const OVER_BUDGET = Symbol("over budget")

  async function work(query, deadline = Infinity) {
    const started = Date.now()
    const base = { file: null, line: null, column: null, owner: null, candidates: [], textSources: [] }
    if (!query.tagName) return { ...base, confidence: "none", reason: "no tag" }
    // Checked after each batch of parsing, not only by the timer: a batch of
    // reads that lands in one turn of the event loop runs every parse before
    // a timer gets its turn, and the answer must still be the budget's.
    const spent = () => {
      if (Date.now() > deadline) throw OVER_BUDGET
    }

    const hinted = query.file ? resolveEditableSource(config, query.file) : null
    let walked = null
    const ensureList = async () => {
      if (!walked) {
        walked = await list()
        spent()
      }
      return walked
    }
    const finish = async (answer) => {
      // The analysis between the last batch and here can outlast a tight
      // budget on a loaded machine; the answer is still the budget's.
      spent()
      const texts = query.wantText ? await textSources((await ensureList()).files, query.text, spent) : []
      return { ...base, ...answer, textSources: texts, truncated: walked?.truncated ?? false, ms: Date.now() - started }
    }

    const scoreAndFinish = async (searched, inOwner, owner, skipped, fromStack) => {
      if (!searched.length) {
        return finish({ confidence: "none", reason: (fromStack ? query.components : query.owners).some(Boolean) ? "component not found in the project" : "no component" })
      }
      let matches = []
      for (const entry of searched) {
        const analysis = analysisOf(entry)
        matches.push(...(await scoreIn(entry, analysis.hosts.filter(inOwner), query)))
        spent()
      }
      let outside = false
      if (!matches.length) {
        // JSX in a helper outside the component body (a module-level render
        // function), in the same files. Never exact: it is not where the owner's
        // own body writes it.
        for (const entry of searched) {
          const analysis = analysisOf(entry)
          matches.push(...(await scoreIn(entry, analysis.hosts.filter((candidate) => !inOwner(candidate)), query)))
        }
        outside = matches.length > 0
      }
      rank(matches)

      if (!matches.length) return finish({ confidence: "none", owner, reason: "no written element matches" })
      const top = describe(matches[0])
      const ownerName = owner ?? top.owner
      if (matches.length === 1 && !outside && !skipped) {
        return finish({ confidence: "exact", via: fromStack ? "stack" : "owner", ...top, owner: ownerName })
      }
      return finish({
        confidence: "likely",
        via: fromStack ? "stack" : "owner",
        owner: ownerName,
        candidates: matches.slice(0, MAX_CANDIDATES).map(describe),
        reason: matches.length > 1 ? `${matches.length} written elements match` : skipped ? "the nearest owner is not in the project" : "written outside the component body",
      })
    }

    // React 18 and older stamp the element's own position on its fiber. Taken
    // as exact when that line of that file writes an element of this tag.
    // Checked BEFORE walking the repository so a hinted hit costs one file read.
    if (hinted && query.line) {
      const entry = await load(hinted)
      const analysis = entry && analysisOf(entry)
      const host = analysis?.hosts.find((candidate) => candidate.line === query.line && candidate.tagName === query.tagName)
      if (host) {
        return finish({
          confidence: "exact",
          via: "debug-source",
          ...describe({ entry, candidate: host }),
          owner: query.owners.find(Boolean) ?? host.component?.[0] ?? null,
        })
      }
    }

    // Which names to search: the owner chain when the page read one (the
    // element is written in the first of them the project declares), else the
    // component stack above the element (the owner is always among them).
    const fromStack = !query.owners.length
    const names = fromStack ? query.components : query.owners

    // React 19 fast path: when React gave us `query.file` (`hinted`), check that
    // single file before walking the project. By the tie-breaker rule below, if
    // `hinted` declares `names[0]` (or `names[0]` is anonymous), `hinted` is
    // guaranteed to be the sole file searched — no full-repo walk or parse needed.
    if (!fromStack && hinted) {
      if (!names[0]) {
        const entry = await load(hinted)
        if (entry && analysisOf(entry)) {
          return scoreAndFinish([entry], () => true, null, false, false)
        }
        return finish({ confidence: "none", reason: names.some(Boolean) ? "component not found in the project" : "no component" })
      }
      if (JSX_EXTENSIONS.has(path.extname(hinted).toLowerCase())) {
        const entry = await load(hinted)
        const analysis = entry && analysisOf(entry)
        if (analysis?.components.has(names[0])) {
          const targetName = names[0]
          return scoreAndFinish([entry], (candidate) => Boolean(candidate.component?.includes(targetName)), targetName, false, false)
        }
      }
    } else if (!fromStack && !names[0]) {
      return finish({ confidence: "none", reason: names.some(Boolean) ? "component not found in the project" : "no component" })
    }

    const currentWalk = await ensureList()
    const entries = await loadAll(currentWalk.jsxFiles)
    spent()
    const declaring = (name) => {
      if (!name) return []
      const escaped = name.replace(/\$/g, "\\$")
      // Conservative declaration pre-filter: avoids Babel-parsing every file that
      // merely imports or renders `<Name />`, while keeping `\u` escapes safe.
      const declPattern = new RegExp(`(?:\\b(?:function|class|const|let|var)\\s+${escaped}\\b|\\b${escaped}\\s*=|function\\s*\\*\\s*${escaped}\\b)`)
      const hits = []
      for (const entry of entries) {
        spent()
        if (!entry || entry.kind === "invalid") continue
        if (entry.kind === "raw") {
          if (!entry.source.includes(name) && !entry.source.includes("\\u")) continue
          if (!declPattern.test(entry.source) && !entry.source.includes("\\u")) continue
        }
        if (analysisOf(entry)?.components.has(name)) hits.push(entry)
      }
      return hits
    }

    let owner = null
    let skipped = false
    let searched = []
    let inOwner = null
    if (!fromStack) {
      for (const [index, name] of names.entries()) {
        if (!name) continue
        let found = declaring(name)
        if (!found.length) continue
        // The same name in two files: React's own file for the element decides.
        if (found.length > 1 && hinted) {
          const pick = found.filter((entry) => entry.file === hinted)
          if (pick.length) found = pick
        }
        owner = name
        skipped = index > 0
        searched = found
        inOwner = (candidate) => Boolean(candidate.component?.includes(name))
        break
      }
    } else {
      const set = new Set(names)
      searched = [...new Set(names.flatMap((name) => declaring(name)))]
      inOwner = (candidate) => Boolean(candidate.component?.some((name) => set.has(name)))
    }

    return scoreAndFinish(searched, inOwner, owner, skipped, fromStack)
  }

  return {
    /**
     * `{ confidence, file, line, column, owner, candidates, textSources, via,
     * reason, ms }`. `file` and `line` are set only when `exact`; `likely`
     * puts its ranked guesses in `candidates`. Never rejects.
     */
    async locate(raw) {
      const query = normalizeQuery(raw)
      const none = { confidence: "none", file: null, line: null, column: null, owner: null, candidates: [], textSources: [] }
      const pending = work(query, Date.now() + budgetMs).catch((error) =>
        error === OVER_BUDGET
          ? { ...none, reason: "timeout" }
          : { ...none, reason: `failed: ${String(error?.message ?? error).slice(0, 200)}` }
      )
      let timer
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ...none, reason: "timeout" }), budgetMs)
        timer.unref?.()
      })
      try {
        return await Promise.race([pending, timeout])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
