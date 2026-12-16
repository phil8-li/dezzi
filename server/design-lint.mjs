/**
 * The design-system audit: which checkers this project has, what they found,
 * and the narrow set of findings this editor is willing to rewrite for you.
 *
 * A checker already installed in the project is the only kind worth running.
 * This package ships none of its own and resolves every one of them from the
 * PROJECT's `node_modules`, the way `server/variants.mjs` and
 * `server/component-usage.mjs` resolve the host's parser: a linter bundled here
 * would be checking the designer's stylesheet against a configuration nobody in
 * their repository wrote, and would disagree with the `npm run lint` their CI
 * runs. The audit is a second face on the check the project already has, never
 * a second opinion about it.
 *
 * Four decisions shape everything below.
 *
 * A CHECKER IS REPORTED, NEVER ASSUMED. `tools()` answers "will this run, and
 * why" for every checker it knows about, from evidence on disk. The failure
 * this prevents is the one that makes an audit worthless: a checker that
 * silently does not run turns "no issues" into a lie, and the user has no way
 * to see the difference between a clean project and a switched-off rule. So an
 * unavailable checker is still returned, with a sentence saying what is missing.
 *
 * APPLICABILITY IS PART OF AVAILABILITY. One of these checkers reads Tailwind
 * utility classes and nothing else — its own token discovery returns null on a
 * design system built out of custom properties, and its unknown-class rule then
 * reports every ordinary class name in the project as an error. Measured on one
 * real project that was 7,865 errors. Running it there is not a stricter audit;
 * it is a wall of false positives that makes every true finding unfindable, and
 * a user who scrolls past a thousand wrong answers stops believing the right
 * ones. So "applicable to this project" is checked as hard as "installed", and
 * a checker that does not apply says so in plain words.
 *
 * A FINDING NEEDS AN ELEMENT, NOT A LINE. Every one of these tools reports a
 * file and a line, which is all a terminal needs and nothing a canvas can use:
 * there is no line number on screen. So each finding is enriched here with the
 * SELECTOR of the rule whose block it sits in, parsed out of the stylesheet
 * with postcss, and that selector is what the marker layer runs against the
 * live DOM. A finding in a template rather than a stylesheet has no enclosing
 * rule, and says so with a null rather than a guess.
 *
 * A FIX IS ONLY EVER ONE THE TOOL NAMED. These messages carry their own remedy,
 * and only sometimes: "Use var(--x)" and "Did you mean --x?" each name exactly
 * one replacement, while a message listing the nearest few candidates names
 * three guesses. Picking one of three for the user is how an audit silently
 * changes a colour nobody chose — so a finding with no single named token is
 * reported as unfixable and the row says why. An Auto Fix that invents a token
 * is worse than no Auto Fix, because the user stops reading the diff.
 *
 * Each tool runs in a CHILD PROCESS. These are third-party checkers walking the
 * whole project, and this process is the one holding the designer's unsaved
 * state: a linter that throws takes only its own child down, a linter that
 * loops is killed at the deadline instead of hanging the editor, and a linter
 * that leaks memory over a large repository exits with the child. It also makes
 * the 60-second bound real rather than decorative — a synchronous checker
 * cannot be preempted by a `Promise.race` inside the process running it, which
 * is exactly the checker most likely to need the bound.
 */

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import fs from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { agentEnv } from "../runtime/local-agents/env.mjs"
import { onExit } from "../runtime/exit-hooks.mjs"
import { httpError as badRequest } from "../runtime/http-error.mjs"
import { resolveInsideProject } from "../runtime/source-guard.mjs"
import { writeFileAtomicAsync } from "../runtime/state-dir.mjs"
import {
  TAILWIND_CONFIG_FILES,
  detectHostDesignSystem,
  importedStylesheetFiles,
} from "./design-system-detect.mjs"
import { createLimiter, dirsFresh, getProjectWatcher, stampDir } from "./file-io.mjs"
import { keepUnreadable } from "./library-auth.mjs"
import { settleValue } from "./library-values.mjs"
import { createSerial } from "./serial.mjs"

/**
 * The checkers this module knows how to drive, and the names the panel shows.
 *
 * `tokens` is Dezzi's built-in zero-dependency checker: it runs against the
 * project's own tokens (enabled libraries, detected or configured stylesheets,
 * Tailwind scale, DESIGN.md, and declared CSS custom properties) whenever the
 * project does not already run an external token checker (`stylelint` or
 * `ds-lint`). The other three are product names of optional project checkers.
 * Nothing here knows or cares what a project's tokens are called.
 */
const TOOLS = [
  { id: "tokens", name: "Tokens (built-in)" },
  { id: "stylelint", name: "Tokens (Stylelint)" },
  { id: "ds-lint", name: "ds-lint" },
  { id: "shadcn", name: "shadcn/lint" },
]
const TOOL_IDS = TOOLS.map((tool) => tool.id)

/**
 * A checker gets a minute, then it is killed.
 *
 * Long enough that a first run over a repository with a few thousand
 * stylesheets finishes, short enough that a designer who clicked Audit and is
 * watching a spinner gets an answer rather than a hang. What comes back on a
 * timeout is an error for that one tool; the others' findings are unaffected.
 */
const TOOL_DEADLINE_MS = 60_000

/**
 * The ceiling on one audit.
 *
 * Not a performance guard so much as an honesty one: a project whose
 * configuration is wrong — a token source naming a file the page does not load
 * — produces a finding on nearly every line, and neither a list nor a canvas
 * can show that. Past this the list is truncated and `truncated` says so, which
 * is a panel that can tell the user their configuration is off. Silently
 * showing the first few hundred is a panel that looks like it worked.
 */
const MAX_FINDINGS = 5000

/** One gesture — Fix all over a page's worth of findings — and nothing larger. */
const MAX_IDS_PER_REQUEST = 500

/** Past this a "stylesheet" is a build artifact, and slicing it is a stall. */
const MAX_SOURCE_BYTES = 4 * 1024 * 1024

/** What a child may print before we stop believing it is a findings payload. */
const MAX_CHILD_OUTPUT = 64 * 1024 * 1024

/** A finding id is a hash this module minted; anything else is a client composing one. */
const FINDING_ID_PATTERN = /^[a-f0-9]{16}$/

/** Only these are parsed as CSS. A template has no enclosing rule by construction. */
const STYLESHEET_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less", ".pcss", ".postcss"])

/** Vendored, generated, or somebody else's code — never part of this project's design system. */
const SKIP_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  "tmp",
])

/**
 * Where a checker's configuration is allowed to live.
 *
 * Read as TEXT, never loaded. Three of these five shapes are JavaScript, and
 * loading one executes project code — which is a perfectly reasonable thing to
 * do when the user has asked for an audit and an entirely unreasonable thing to
 * do during a cheap "which checkers exist here" probe that runs every time a
 * panel opens. So detection reads bytes and the checker itself loads the file
 * later, in its own child process, only once the user has asked it to run.
 */
const STYLELINT_CONFIG_FILES = [
  ".stylelintrc",
  ".stylelintrc.json",
  ".stylelintrc.yaml",
  ".stylelintrc.yml",
  ".stylelintrc.js",
  ".stylelintrc.cjs",
  ".stylelintrc.mjs",
  "stylelint.config.js",
  "stylelint.config.cjs",
  "stylelint.config.mjs",
  "stylelint.config.ts",
]

const DS_LINT_CONFIG_FILES = ["dslint.config.json", ".dslintrc.json", ".dslintrc"]

/**
 * The directives that say a stylesheet is Tailwind's, in both of its dialects.
 * v3 pulls in layers with `@tailwind`; v4 declares the theme inline with
 * `@theme` and imports the framework by name.
 */
const TAILWIND_DIRECTIVE = /@tailwind\b|@theme\b|@import\s+["']tailwindcss/

/** What the child prints before its JSON, so a checker's own chatter cannot be mistaken for it. */
const CHILD_SENTINEL = "__design_lint_payload__"
const CHILD_FLAG = "--design-lint-tool"

/** How many stylesheets a Tailwind probe will open before it answers from what it has. */
const MAX_TAILWIND_PROBES = 300
/** Enough of a stylesheet to find a directive that only ever appears at the top of one. */
const TAILWIND_PROBE_BYTES = 64 * 1024

/** A POSIX, project-relative path, or null for a file outside the project. */
function projectRelative(projectRoot, absolute) {
  const relative = path.relative(projectRoot, absolute)
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null
  return relative.split(path.sep).join("/")
}

/** A resolver rooted at the project, so every checker comes from the project's own tree. */
function projectRequire(projectRoot) {
  return createRequire(path.join(projectRoot, "package.json"))
}

/** The absolute path a package resolves to from the project, or null when it is not installed. */
function resolveFromProject(projectRoot, specifier) {
  try {
    return projectRequire(projectRoot).resolve(specifier)
  } catch {
    return null
  }
}

/** A package's entry point as an import URL, so an ESM-only checker loads. */
function importUrl(resolved) {
  return pathToFileURL(resolved).href
}

async function readTextIfPresent(file, limit = MAX_SOURCE_BYTES) {
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > limit) return null
    return await fs.readFile(file, "utf8")
  } catch {
    return null
  }
}

/**
 * The first of `names` present at the project root, as `{ file, text }`.
 *
 * Every candidate is asked for at once and the earliest in the list wins, so the
 * answer is the one a probe in list order gives; one at a time, a panel opening
 * paid a round trip per spelling that is not there. `mayExist` lets a caller
 * that has already listed the root skip the spellings it knows are absent.
 */
async function readFirstPresent(projectRoot, names, mayExist = () => true) {
  const texts = await Promise.all(
    names.map((name) => (mayExist(name) ? readTextIfPresent(path.join(projectRoot, name), 512 * 1024) : null))
  )
  const index = texts.findIndex((text) => text !== null)
  return index === -1 ? null : { file: names[index], text: texts[index] }
}

/**
 * The stylelint configuration this project carries, as the two facts detection
 * and the runner each need: where it is, and what it says.
 *
 * `package.json`'s `stylelint` key counts, because a project with three lines
 * of configuration very reasonably puts them there rather than in a sixth
 * dotfile, and a checker configured that way is just as configured.
 */
async function readStylelintConfig(projectRoot, mayExist) {
  const [found, packageText] = await Promise.all([
    readFirstPresent(projectRoot, STYLELINT_CONFIG_FILES, mayExist),
    readTextIfPresent(path.join(projectRoot, "package.json"), 512 * 1024),
  ])
  if (found !== null) return found
  if (packageText !== null) {
    try {
      const parsed = JSON.parse(packageText)
      if (parsed && typeof parsed === "object" && parsed.stylelint) {
        return { file: "package.json", text: JSON.stringify(parsed.stylelint) }
      }
    } catch {
      // A package.json this process cannot parse is one npm cannot either, and
      // saying so is the host's job rather than the audit's.
    }
  }
  return null
}

/**
 * Whether a stylelint configuration is pointed at design-system compliance
 * rather than at formatting.
 *
 * Stated in generic token vocabulary on purpose. Keying on one plugin's package
 * name would make this feature true for one project and quietly false for the
 * next one, which spells the same idea differently — the same reason the
 * library classifier in `server/library-sources.mjs` reads word segments
 * instead of a vendor's prefix. Any plugin or rule whose name mentions tokens
 * or colour is a configuration that will have something to say about a design
 * system; a config that mentions neither is a formatter, and reporting a
 * formatter as a design-system checker is how a green audit lies.
 */
function checksDesignSystem(configText) {
  return /token|colour|color/i.test(configText)
}

/**
 * Whether the configuration teaches stylelint to read anything that is not CSS.
 *
 * It decides which files the run is pointed at. Handing stylelint an HTML file
 * with no custom syntax configured does not produce findings, it produces a
 * parse error per file — noise that would land in the list looking exactly like
 * a design-system violation. So templates are audited only where the project
 * has said how to read them.
 */
function readsTemplates(configText) {
  return /customSyntax/i.test(configText)
}

/**
 * Whether this project is a Tailwind project, which is the load-bearing half of
 * one checker's availability. See the header: the cost of getting this wrong is
 * thousands of false positives, not a missing check.
 *
 * Two kinds of evidence, both of them things a Tailwind project has and a
 * custom-property design system does not: a config file at the root, or one of
 * the framework's own at-rules in a stylesheet. A dependency in `package.json`
 * deliberately does not count — an installed package is not a used one, and
 * this is the question where a false yes is expensive.
 */
async function detectTailwind(projectRoot, rootEntries, mayExist = () => true) {
  const candidates = TAILWIND_CONFIG_FILES.filter(mayExist)
  if (candidates.length > 0) {
    const configs = await Promise.all(
      candidates.map((name) => fs.stat(path.join(projectRoot, name)).then((stat) => stat.isFile(), () => false))
    )
    const config = configs.indexOf(true)
    if (config !== -1) return { uses: true, evidence: candidates[config] }
  }

  // Depth-first in listing order, as before, but a directory's subdirectories
  // are listed the moment the directory is, so descending into one awaits a
  // listing already on its way instead of a round trip per directory in series.
  // A listing already in hand is taken without an await, so the first of those
  // requests leave before this function first yields.
  const list = (dir) => fs.readdir(dir, { withFileTypes: true }).catch(() => null)
  let probed = 0
  const walk = async (dir, listing) => {
    if (probed >= MAX_TAILWIND_PROBES) return null
    const entries = Array.isArray(listing) ? listing : await listing
    if (!entries) return null
    const children = new Map()
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIRECTORIES.has(entry.name)) {
        const full = path.join(dir, entry.name)
        children.set(entry.name, { full, listing: list(full) })
      }
    }
    for (const entry of entries) {
      if (probed >= MAX_TAILWIND_PROBES) return null
      const child = children.get(entry.name)
      if (child) {
        const found = await walk(child.full, child.listing)
        if (found) return found
        continue
      }
      if (entry.name.startsWith(".") || entry.isDirectory()) continue
      if (!STYLESHEET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
      const full = path.join(dir, entry.name)
      probed += 1
      const head = await readTextIfPresent(full, TAILWIND_PROBE_BYTES)
      if (head !== null && TAILWIND_DIRECTIVE.test(head)) {
        return { uses: true, evidence: projectRelative(projectRoot, full) ?? entry.name }
      }
    }
    return null
  }

  return (await walk(projectRoot, rootEntries ?? list(projectRoot))) ?? { uses: false, evidence: null }
}

/* -------------------------------------------------------------------------
 * Normalization: one finding shape out of three tools
 * ---------------------------------------------------------------------- */

function normalizeSeverity(value) {
  if (value === 2 || value === "error") return "error"
  return "warning"
}

/**
 * A message with its own rule name taken off the end.
 *
 * Only when the trailing parenthetical IS the rule name — a message that
 * genuinely ends in a parenthetical keeps it, because trimming whatever happens
 * to be in the last brackets would eat the half of the sentence that names the
 * fix.
 */
function cleanMessage(text, rule) {
  const value = String(text ?? "").trim()
  const suffix = ` (${rule})`
  return value.endsWith(suffix) ? value.slice(0, -suffix.length).trim() : value
}

/**
 * The single token a message tells the user to write, or null when it names
 * none, or more than one.
 *
 * Two grammars are a fix, and they are the two that name exactly one token:
 * an explicit "Use var(--x)" instruction, and a "Did you mean --x?" correction.
 * Everything else is null — most importantly a message that lists the nearest
 * few candidates, which reads like a fix and is not one. "Nearest: --a, --b,
 * --c" is the tool saying it does not know; turning that into a one-click Auto
 * Fix would have the editor choose a colour on the user's behalf and report
 * success. Two different tokens named in one message is the same problem and
 * gets the same answer.
 */
function namedToken(message) {
  const named = (pattern) => {
    const found = new Set()
    for (const match of message.matchAll(pattern)) found.add(match[1])
    return found.size === 1 ? [...found][0] : null
  }
  return (
    named(/\buse\s+var\(\s*(--[A-Za-z0-9_-]+)\s*\)/gi) ??
    named(/\bdid you mean\s+(--[A-Za-z0-9_-]+)\s*\?/gi)
  )
}

/**
 * The replacement text for a named token, in the shape the finding's own
 * snippet is in.
 *
 * The two grammars cover ranges of two different kinds. A raw-colour finding
 * covers the literal `rgba(0, 0, 0, .16)`, and replacing it means writing a
 * `var()` call. An undeclared-token finding covers the token NAME inside an
 * existing `var(--typo)` call, and writing `var(--x)` over that would produce
 * `var(var(--x))`. So the shape is read off the snippet rather than off the
 * tool: a range that is already a token name is replaced with a token name.
 */
/**
 * A single named Tailwind utility class replacing an arbitrary-value class of
 * the same utility prefix (`rounded-[12px]` -> `rounded-medium`), or null.
 *
 * Requiring the replacement to share the snippet's own utility prefix keeps
 * plain English words after "Use" from ever being mistaken for a class name.
 */
function namedTailwindClass(message, snippet) {
  const match =
    /^((?:[a-z0-9-]+:)*!?(?:rounded(?:-[trblse]{1,2})?|p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap(?:-[xy])?)-)\[[^\]]+\]$/.exec(
      snippet.trim()
    )
  if (!match) return null
  const prefix = match[1]
  const found = new Set()
  for (const hit of message.matchAll(/\buse\s+([a-z0-9:!-]+)\b/gi)) {
    const candidate = hit[1]
    if (candidate.startsWith(prefix) && !candidate.includes("[")) found.add(candidate)
  }
  return found.size === 1 ? [...found][0] : null
}

function replacementFor(message, snippet) {
  if (!snippet) return null
  const token = namedToken(message)
  if (token) {
    if (snippet.trim().startsWith("--")) return token
    return `var(${token})`
  }
  return namedTailwindClass(message, snippet)
}

/* -------------------------------------------------------------------------
 * Enrichment: the selector, the property and the exact bytes
 * ---------------------------------------------------------------------- */

/** Byte offsets of each line start, so a 1-based line/column becomes an index. */
function lineStarts(text) {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") starts.push(index + 1)
  }
  return starts
}

function offsetAt(starts, text, line, column) {
  if (!Number.isFinite(line) || !Number.isFinite(column)) return -1
  if (line < 1 || line > starts.length) return -1
  const offset = starts[line - 1] + Math.max(0, column - 1)
  return offset > text.length ? -1 : offset
}

/** Inverse of `offsetAt`: a 0-based byte offset as 1-based `{ line, column }`. */
function positionAt(starts, offset) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 }
}

/** A selector as one line, because a marker's tooltip is one line. */
function flattenSelector(selector) {
  const value = String(selector ?? "")
    .replace(/\s+/g, " ")
    .trim()
  return value ? value.slice(0, 300) : null
}

/** At-rules whose declarations are not element styles (keyframes, fonts, etc.). */
const NON_STYLE_AT_RULES = new Set([
  "font-face",
  "keyframes",
  "-webkit-keyframes",
  "-moz-keyframes",
  "property",
  "counter-style",
  "page",
  "font-palette-values",
  "font-feature-values",
  "position-try",
  "view-transition",
])

/** At-rules that wrap ordinary style rules without becoming part of their selector. */
const GROUPING_AT_RULES = new Set([
  "media",
  "supports",
  "layer",
  "container",
  "scope",
  "document",
  "starting-style",
])

/** Combine a nested CSS/SCSS selector with its enclosing rule selector. */
function combineNestedSelector(parent, child) {
  const cleanChild = flattenSelector(child)
  if (!cleanChild) return parent
  if (!parent) return cleanChild
  const parents = parent.split(",").map((part) => part.trim()).filter(Boolean)
  const children = cleanChild.split(",").map((part) => part.trim()).filter(Boolean)
  if (parents.length * children.length > 24) return cleanChild
  const out = []
  for (const p of parents) {
    for (const c of children) {
      out.push(c.includes("&") ? c.replace(/&/g, p) : `${p} ${c}`)
    }
  }
  return flattenSelector(out.join(", "))
}

/** Trim leading and trailing whitespace and CSS comments, returning exact offsets. */
function trimCssSpan(text, start, end, allowLineComments) {
  let s = start
  let e = end
  while (s < e) {
    const ch = text[s]
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f") {
      s += 1
      continue
    }
    if (ch === "/" && text[s + 1] === "*") {
      const close = text.indexOf("*/", s + 2)
      if (close === -1 || close + 2 > e) break
      s = close + 2
      continue
    }
    if (allowLineComments && ch === "/" && text[s + 1] === "/") {
      const nl = text.indexOf("\n", s + 2)
      if (nl === -1 || nl >= e) {
        s = e
        break
      }
      s = nl + 1
      continue
    }
    break
  }
  while (e > s) {
    const ch = text[e - 1]
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f") {
      e -= 1
      continue
    }
    if (ch === "/" && e - 2 >= s && text[e - 2] === "*") {
      const open = text.lastIndexOf("/*", e - 3)
      if (open < s) break
      e = open
      continue
    }
    break
  }
  return { start: s, end: e }
}

/** Strip CSS comments from a short selector header without moving offsets in the file. */
function stripHeaderComments(header, allowLineComments) {
  let out = ""
  let quote = ""
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i]
    if (quote) {
      out += ch
      if (ch === "\\" && i + 1 < header.length) {
        out += header[i + 1]
        i += 1
      } else if (ch === quote) quote = ""
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      continue
    }
    if (ch === "/" && header[i + 1] === "*") {
      const close = header.indexOf("*/", i + 2)
      if (close === -1) break
      out += " "
      i = close + 1
      continue
    }
    if (allowLineComments && ch === "/" && header[i + 1] === "/") {
      const nl = header.indexOf("\n", i + 2)
      if (nl === -1) break
      out += " "
      i = nl
      continue
    }
    out += ch
  }
  return out
}

/**
 * Zero-dependency CSS/SCSS/Less scanner that preserves exact byte offsets.
 *
 * Used in two places: as the fallback indexer in `enrich()` when the project
 * has no `postcss` installed (so static HTML and zero-dependency prototypes
 * still get canvas markers), and as the parser for the built-in `tokens`
 * checker. It never strips text before scanning, so every recorded offset
 * indexes directly into the original file.
 */
function scanCssText(text, { baseOffset = 0, allowLineComments = false } = {}) {
  const rules = []
  const declarations = []
  const stack = []
  let stmtStart = 0
  let quote = ""
  let parens = 0

  const currentSelector = () => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i].resolvedSelector) return stack[i].resolvedSelector
    }
    return null
  }
  const insideNonStyleAtRule = () => stack.some((frame) => frame.nonStyle)
  const insideThemeAtRule = () => stack.some((frame) => frame.atName === "theme")
  const enclosingAtRules = () => stack.filter((frame) => frame.isAtRule).map((frame) => frame.atName)

  const recordDecl = (rawStart, rawEnd) => {
    const trimmed = trimCssSpan(text, rawStart, rawEnd, allowLineComments)
    if (trimmed.start >= trimmed.end) return
    if (text[trimmed.start] === "@") return
    // Find the first top-level colon separating property from value.
    let colon = -1
    let q = ""
    let p = 0
    for (let i = trimmed.start; i < trimmed.end; i += 1) {
      const ch = text[i]
      if (q) {
        if (ch === "\\") i += 1
        else if (ch === q) q = ""
        continue
      }
      if (ch === "/" && text[i + 1] === "*") {
        const close = text.indexOf("*/", i + 2)
        if (close === -1 || close + 2 > trimmed.end) break
        i = close + 1
        continue
      }
      if (ch === '"' || ch === "'") {
        q = ch
        continue
      }
      if (ch === "(") p += 1
      else if (ch === ")") p = Math.max(0, p - 1)
      else if (ch === ":" && p === 0) {
        colon = i
        break
      }
    }
    if (colon === -1) return
    const propSpan = trimCssSpan(text, trimmed.start, colon, allowLineComments)
    const prop = text.slice(propSpan.start, propSpan.end)
    if (!/^(--[A-Za-z0-9_-]+|[a-zA-Z_-][a-zA-Z0-9_-]*)$/.test(prop)) return
    const valSpan = trimCssSpan(text, colon + 1, trimmed.end, allowLineComments)
    if (valSpan.start >= valSpan.end) return
    const isCustomProp = prop.startsWith("--")
    const selector = currentSelector()
    declarations.push({
      startOffset: baseOffset + trimmed.start,
      endOffset: baseOffset + trimmed.end,
      propStart: baseOffset + propSpan.start,
      propEnd: baseOffset + propSpan.end,
      valueStart: baseOffset + valSpan.start,
      valueEnd: baseOffset + valSpan.end,
      prop: isCustomProp ? prop : prop.toLowerCase(),
      value: text.slice(valSpan.start, valSpan.end),
      selector,
      nonStyle: insideNonStyleAtRule(),
      inTheme: insideThemeAtRule(),
      atRules: enclosingAtRules(),
      isCustomProp,
    })
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === "\\") i += 1
      else if (ch === quote) quote = ""
      continue
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2)
      if (close === -1) break
      i = close + 1
      continue
    }
    if (allowLineComments && parens === 0 && ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2)
      if (nl === -1) break
      i = nl
      continue
    }
    if (ch === "\\") {
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === "(") {
      parens += 1
      continue
    }
    if (ch === ")") {
      parens = Math.max(0, parens - 1)
      continue
    }
    if (parens > 0) continue

    if (ch === "{") {
      const headerSpan = trimCssSpan(text, stmtStart, i, allowLineComments)
      const rawHeader = stripHeaderComments(text.slice(headerSpan.start, headerSpan.end), allowLineComments).trim()
      const atMatch = /^@([a-zA-Z0-9_-]+)/.exec(rawHeader)
      const isAtRule = atMatch !== null
      const atName = atMatch ? atMatch[1].toLowerCase() : null
      const nonStyle = isAtRule && NON_STYLE_AT_RULES.has(atName)
      const isGrouping = isAtRule && (GROUPING_AT_RULES.has(atName) || atName === "theme")
      let resolvedSelector = null
      if (!isAtRule && !insideNonStyleAtRule()) {
        resolvedSelector = combineNestedSelector(currentSelector(), rawHeader)
      }
      stack.push({
        startOffset: baseOffset + headerSpan.start,
        isAtRule,
        atName,
        nonStyle,
        isGrouping,
        resolvedSelector,
      })
      stmtStart = i + 1
      continue
    }

    if (ch === ";") {
      if (stack.length > 0) recordDecl(stmtStart, i)
      stmtStart = i + 1
      continue
    }

    if (ch === "}") {
      if (stack.length > 0) {
        recordDecl(stmtStart, i)
        const frame = stack.pop()
        if (frame && frame.resolvedSelector && !frame.isAtRule && !frame.nonStyle) {
          rules.push({
            startOffset: frame.startOffset,
            endOffset: baseOffset + i + 1,
            selector: frame.resolvedSelector,
          })
        }
      }
      stmtStart = i + 1
    }
  }

  return { rules, declarations }
}

/** Extract `<style>...</style>` blocks from HTML/Vue/Svelte outside comments and scripts. */
function extractHtmlStyleBlocks(html) {
  const blocks = []
  const lower = html.toLowerCase()
  let i = 0
  while (i < html.length) {
    if (lower.startsWith("<!--", i)) {
      const end = lower.indexOf("-->", i + 4)
      i = end === -1 ? html.length : end + 3
      continue
    }
    if (lower.startsWith("<script", i) && /[\s>/]/.test(lower[i + 7] ?? "")) {
      const close = lower.indexOf("</script", i + 7)
      if (close === -1) break
      const gt = lower.indexOf(">", close + 8)
      i = gt === -1 ? html.length : gt + 1
      continue
    }
    if (lower.startsWith("<style", i) && /[\s>/]/.test(lower[i + 6] ?? "")) {
      const openEnd = html.indexOf(">", i + 6)
      if (openEnd === -1) break
      const closeStart = lower.indexOf("</style", openEnd + 1)
      if (closeStart === -1) break
      const closeEnd = html.indexOf(">", closeStart + 7)
      blocks.push({
        startOffset: openEnd + 1,
        text: html.slice(openEnd + 1, closeStart),
      })
      i = closeEnd === -1 ? html.length : closeEnd + 1
      continue
    }
    i += 1
  }
  return blocks
}

function prepareRanges(ranges) {
  if (ranges.length <= 1) {
    ranges.prefixMaxEnd = ranges.length === 1 ? [ranges[0].endLine] : []
    return ranges
  }
  let sorted = true
  for (let i = 1; i < ranges.length; i += 1) {
    const prev = ranges[i - 1]
    const curr = ranges[i]
    if (curr.startLine < prev.startLine || (curr.startLine === prev.startLine && curr.startColumn < prev.startColumn)) {
      sorted = false
      break
    }
  }
  if (!sorted) {
    ranges.sort((a, b) => a.startLine - b.startLine || a.startColumn - b.startColumn)
  }
  const maxEnd = new Int32Array(ranges.length)
  let running = 0
  for (let i = 0; i < ranges.length; i += 1) {
    if (ranges[i].endLine > running) running = ranges[i].endLine
    maxEnd[i] = running
  }
  ranges.prefixMaxEnd = maxEnd
  return ranges
}

function buildFallbackIndexFromScanned(scanned, starts) {
  const toRange = (startOffset, endOffset, value) => {
    const start = positionAt(starts, startOffset)
    const end = positionAt(starts, endOffset)
    return {
      startLine: start.line,
      startColumn: start.column,
      endLine: end.line,
      endColumn: end.column,
      value,
    }
  }
  return {
    rules: prepareRanges(scanned.rules.map((rule) => toRange(rule.startOffset, rule.endOffset, rule.selector))),
    declarations: prepareRanges(scanned.declarations.map((decl) => toRange(decl.startOffset, decl.endOffset, decl.prop))),
  }
}

/** Postcss-free rule and declaration index for CSS, SCSS, Less, and HTML `<style>`. */
function fallbackStylesheetIndex(text, starts, file) {
  const ext = path.extname(file).toLowerCase()
  const allowLineComments = ext === ".scss" || ext === ".sass" || ext === ".less"
  let scanned
  if (ext === ".html" || ext === ".htm" || ext === ".vue" || ext === ".svelte") {
    const rules = []
    const declarations = []
    for (const block of extractHtmlStyleBlocks(text)) {
      const part = scanCssText(block.text, { baseOffset: block.startOffset })
      rules.push(...part.rules)
      declarations.push(...part.declarations)
    }
    scanned = { rules, declarations }
  } else if (STYLESHEET_EXTENSIONS.has(ext)) {
    scanned = scanCssText(text, { baseOffset: 0, allowLineComments })
  } else {
    return null
  }
  return buildFallbackIndexFromScanned(scanned, starts)
}

/**
 * Every rule and declaration in a stylesheet, as flat ranges sorted so the
 * innermost containing one can be found by a scan.
 *
 * postcss is resolved from the PROJECT, the same as the checkers — it is
 * already there as their own dependency, and a copy shipped here would be a
 * second CSS parser disagreeing with the one that produced the finding. When it
 * cannot be resolved at all, every selector is null and the marker layer falls
 * back; the audit still works, it just cannot point at anything.
 */
function stylesheetIndex(postcss, text, file) {
  let root
  try {
    root = postcss.parse(text, { from: file })
  } catch {
    // A file postcss cannot parse is a file with no enclosing rules to find.
    // That is the ordinary case for a template, and a lossy one for a dialect
    // this parser does not speak — either way a null selector is the honest
    // answer and a wrong one would put a marker on the wrong element.
    return null
  }

  const rules = []
  const declarations = []
  const record = (node, into, value) => {
    const start = node.source?.start
    const end = node.source?.end
    if (!start || !end) return
    into.push({
      startLine: start.line,
      startColumn: start.column,
      endLine: end.line,
      endColumn: end.column,
      value,
    })
  }

  root.walkRules((rule) => record(rule, rules, flattenSelector(rule.selector)))
  root.walkDecls((declaration) => record(declaration, declarations, declaration.prop))
  return { rules: prepareRanges(rules), declarations: prepareRanges(declarations) }
}

function contains(range, line, column) {
  if (line < range.startLine || line > range.endLine) return false
  if (line === range.startLine && column < range.startColumn) return false
  if (line === range.endLine && column > range.endColumn) return false
  return true
}

/**
 * The innermost range covering a position.
 *
 * Uses binary search + `prefixMaxEnd` when prepared so large stylesheets resolve
 * in O(log R + nestingDepth) instead of O(R) per finding.
 */
function innermost(ranges, line, column) {
  const n = ranges.length
  if (n === 0) return null
  const prefixMaxEnd = ranges.prefixMaxEnd
  if (prefixMaxEnd) {
    // Upper bound: rightmost index with startLine < line || (startLine === line && startColumn <= column).
    let lo = 0
    let hi = n - 1
    let right = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const r = ranges[mid]
      if (r.startLine < line || (r.startLine === line && r.startColumn <= column)) {
        right = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    // Scanning backward from `right` encounters the greatest (startLine, startColumn) first!
    for (let i = right; i >= 0; i -= 1) {
      if (prefixMaxEnd[i] < line) break
      if (contains(ranges[i], line, column)) return ranges[i].value
    }
    return null
  }
  let best = null
  for (const range of ranges) {
    if (!contains(range, line, column)) continue
    if (
      best === null ||
      range.startLine > best.startLine ||
      (range.startLine === best.startLine && range.startColumn > best.startColumn)
    ) {
      best = range
    }
  }
  return best?.value ?? null
}

/* -------------------------------------------------------------------------
 * The child process: one checker, isolated and on a clock
 * ---------------------------------------------------------------------- */

/**
 * Run one checker in a child and return whatever it printed after the sentinel.
 *
 * The sentinel exists because a checker is free to write to stdout — a plugin
 * logging a deprecation, a config file printing a warning — and a JSON payload
 * with a stray line in front of it is a parse failure reported as a crash. Only
 * what follows the last sentinel is read as the payload.
 *
 * A child that dies without printing one is reported with the tail of its
 * stderr, which is where a module-resolution failure or a stack trace lands.
 * That string reaches the panel, so the user can see WHICH checker failed and
 * roughly why rather than seeing one silently contribute nothing.
 */
/** Active linter children, terminated if the parent process exits mid-audit. */
const activeLintChildren = new Set()
let lintExitHookRegistered = false

function trackLintChild(child) {
  activeLintChildren.add(child)
  if (!lintExitHookRegistered) {
    lintExitHookRegistered = true
    onExit(() => {
      for (const proc of activeLintChildren) {
        try {
          proc.kill("SIGKILL")
        } catch {
          /* already gone */
        }
      }
      activeLintChildren.clear()
    })
  }
  return () => activeLintChildren.delete(child)
}

function runToolInChild(toolId, projectRoot, stdinPayload = null) {
  const self = fileURLToPath(import.meta.url)
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(process.execPath, [self, CHILD_FLAG, toolId, projectRoot], {
        cwd: projectRoot,
        stdio: [stdinPayload !== null ? "pipe" : "ignore", "pipe", "pipe"],
        // The child loads the project's ESLint and Stylelint configs and
        // plugins: project code, which gets no hub token or agent secret.
        env: agentEnv(process.env),
      })
    } catch (error) {
      resolve({ error: error?.message ?? `${toolId} could not be started` })
      return
    }
    const untrack = trackLintChild(child)
    if (stdinPayload !== null && child.stdin) {
      child.stdin.on("error", () => {})
      child.stdin.end(JSON.stringify(stdinPayload))
    }

    let out = ""
    let err = ""
    let settled = false
    const finish = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      untrack()
      resolve(payload)
    }

    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      finish({ error: `${toolId} did not finish within ${TOOL_DEADLINE_MS / 1000} seconds` })
    }, TOOL_DEADLINE_MS)
    timer.unref?.()

    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      if (out.length < MAX_CHILD_OUTPUT) out += chunk
    })
    child.stderr.on("data", (chunk) => {
      if (err.length < 8192) err += chunk
    })

    child.on("error", (error) => finish({ error: error?.message ?? `${toolId} could not be run` }))
    child.on("close", (code) => {
      const at = out.lastIndexOf(CHILD_SENTINEL)
      if (at === -1) {
        const tail = err.trim().split("\n").slice(-3).join(" ").slice(0, 400)
        finish({ error: tail || `${toolId} exited with code ${code} and said nothing` })
        return
      }
      try {
        finish(JSON.parse(out.slice(at + CHILD_SENTINEL.length)))
      } catch {
        finish({ error: `${toolId} produced output this editor could not read` })
      }
    })
  })
}

/* -------------------------------------------------------------------------
 * The child's half: each checker's own API, in its own process
 * ---------------------------------------------------------------------- */

/**
 * Stylelint, through its Node API rather than its CLI, and the reason is not
 * taste.
 *
 * `--formatter json` writes to STDERR whenever there are findings, and the
 * process exits 2. A caller reading stdout and treating a non-zero exit as a
 * crash therefore sees an empty, failed run on precisely the projects that have
 * something to report — a checker that appears to work perfectly right up until
 * it finds something. The Node API hands back a structured result and has no
 * opinion about exit codes.
 */
async function childStylelint(projectRoot) {
  const resolved = projectRequire(projectRoot).resolve("stylelint")
  const stylelint = (await import(importUrl(resolved))).default
  const config = await readStylelintConfig(projectRoot)
  const files = ["**/*.css", "**/*.scss", "**/*.sass", "**/*.less"]
  if (config && readsTemplates(config.text)) files.push("**/*.html", "**/*.htm", "**/*.vue")
  for (const skipped of SKIP_DIRECTORIES) files.push(`!**/${skipped}/**`)

  const result = await stylelint.lint({ cwd: projectRoot, files, allowEmptyInput: true })
  const findings = []
  for (const entry of result.results) {
    if (!entry.source) continue
    for (const warning of entry.warnings) {
      // A syntax error is the checker saying "this is not CSS", not the design
      // system saying "this is wrong". It belongs in a build log, and in a list
      // of compliance findings it is indistinguishable from a real violation.
      if (warning.rule === "CssSyntaxError") continue
      findings.push({
        rule: warning.rule ?? "stylelint",
        severity: warning.severity,
        message: warning.text,
        file: entry.source,
        line: warning.line,
        column: warning.column,
        endLine: warning.endLine ?? warning.line,
        endColumn: warning.endColumn ?? warning.column,
      })
    }
  }
  return { findings }
}

/** ds-lint, whose engine takes the project root and its own config object. */
async function childDsLint(projectRoot) {
  const resolved = projectRequire(projectRoot).resolve("ds-lint")
  const { lint } = await import(importUrl(resolved))

  let config = {}
  for (const name of DS_LINT_CONFIG_FILES) {
    const text = await readTextIfPresent(path.join(projectRoot, name), 512 * 1024)
    if (text === null) continue
    try {
      config = JSON.parse(text)
    } catch {
      throw new Error(`${name} is not valid JSON`)
    }
    break
  }

  const result = lint(projectRoot, config)
  return {
    findings: (result?.findings ?? []).map((finding) => ({
      rule: finding.rule ?? "ds-lint",
      severity: finding.severity,
      message: finding.message,
      file: finding.file,
      line: finding.line,
      column: finding.column,
      endLine: finding.line,
      // `length` is how this engine spells an end, and a missing one collapses
      // the range onto the start rather than guessing how far it runs.
      endColumn: finding.column + (Number.isFinite(finding.length) ? finding.length : 0),
      literal: typeof finding.literal === "string" ? finding.literal : null,
      // The engine's own verdict, honoured as a veto and never as a promise: a
      // finding it will not rewrite itself is not one this editor should.
      fixable: finding.fixable !== false,
    })),
  }
}

/**
 * The Tailwind checker, which is an ESLint plugin rather than a linter — so
 * running it means running ESLint with the plugin loaded and its rules turned
 * on. Every rule the plugin declares is enabled at its defaults, because which
 * rules exist is the plugin's business and hardcoding a list here would go
 * stale the first time it ships another one.
 */
async function childShadcn(projectRoot) {
  const require_ = projectRequire(projectRoot)
  let eslintPath
  try {
    eslintPath = require_.resolve("eslint")
  } catch {
    throw new Error("ESLint is not installed in this project, and this checker is a plugin for it")
  }
  const { ESLint } = await import(importUrl(eslintPath))
  const plugin = (await import(importUrl(require_.resolve("@shadcn/lint")))).default

  const rules = {}
  for (const name of Object.keys(plugin?.rules ?? {})) rules[`shadcn/${name}`] = "error"

  const layer = [
    { ignores: [...SKIP_DIRECTORIES].map((skipped) => `**/${skipped}/**`) },
    { files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"], plugins: { shadcn: plugin }, rules },
  ]

  /**
   * The project's own ESLint configuration is used, with the rules layered on
   * top — not replaced.
   *
   * Replacing it looks tidier and silently does nothing useful: the default
   * parser cannot read TypeScript or JSX, so a run over a TSX codebase reports
   * a parse error per file, every parse error is discarded below for having no
   * rule id, and the audit comes back clean on a project full of violations.
   * That is the worst failure this feature has, because it is indistinguishable
   * from success. The parser, the ignores and the settings all have to come
   * from the project that knows what its own files are.
   *
   * The standalone fallback is for a project with no ESLint configuration at
   * all, or one that already registers this plugin under the same name and
   * refuses a second definition of it.
   */
  const lintWith = async (options) => {
    const eslint = new ESLint({ cwd: projectRoot, errorOnUnmatchedPattern: false, ...options })
    return eslint.lintFiles(["."])
  }
  let results
  try {
    results = await lintWith({ overrideConfig: layer })
  } catch {
    results = await lintWith({ overrideConfigFile: true, overrideConfig: layer })
  }
  const findings = []
  for (const entry of results) {
    for (const message of entry.messages) {
      if (!message.ruleId) continue
      findings.push({
        rule: message.ruleId,
        severity: message.severity,
        message: message.message,
        file: entry.filePath,
        line: message.line,
        column: message.column,
        endLine: message.endLine ?? message.line,
        endColumn: message.endColumn ?? message.column,
      })
    }
  }
  return { findings }
}

/* -------------------------------------------------------------------------
 * Built-in zero-dependency token checker (`tokens`)
 *
 * Works across every prototype shape — plain HTML + CSS, single-file HTML with
 * `<style>` and Tailwind CDN, React/Vite + Tailwind v3/v4, Angular, CSS Modules,
 * consumed npm design-system packages, DESIGN.md, and libraries enabled in the
 * Design system tab — without requiring Stylelint, ds-lint, or shadcn/lint.
 * ---------------------------------------------------------------------- */

const BUILT_IN_SKIP_DIRS = new Set([
  ...SKIP_DIRECTORIES,
  "vendor",
  "third_party",
  "storybook-static",
  "__tests__",
  "__mocks__",
  "fixtures",
  "e2e",
  "cypress",
  "playwright-report",
  "test-results",
  "scratch",
  "shots",
  "_archive",
  "_critique",
  "_evidence",
])

const TEMPLATE_EXTENSIONS = new Set([".html", ".htm", ".vue", ".svelte"])
const JSX_EXTENSIONS = new Set([".tsx", ".jsx"])
const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"])
const MAX_BUILT_IN_FILE_BYTES = 512 * 1024
const MAX_BUILT_IN_FILES = 1500
const MAX_TOKEN_PROBE_FILES = 60

/** Visual color-bearing CSS properties. Mask and content properties are excluded on purpose. */
const COLOR_CSS_PROPERTIES = new Set([
  "color",
  "background",
  "background-color",
  "background-image",
  "border",
  "border-color",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-inline",
  "border-inline-start",
  "border-inline-end",
  "border-inline-color",
  "border-block",
  "border-block-start",
  "border-block-end",
  "border-block-color",
  "outline",
  "outline-color",
  "box-shadow",
  "text-shadow",
  "fill",
  "stroke",
  "caret-color",
  "accent-color",
  "text-decoration",
  "text-decoration-color",
  "column-rule",
  "column-rule-color",
  "stop-color",
  "flood-color",
  "lighting-color",
  "filter",
  "scrollbar-color",
  "text-fill-color",
  "-webkit-text-fill-color",
  "text-stroke",
  "text-stroke-color",
  "-webkit-text-stroke-color",
])

/** React camelCase style properties mapped to their CSS property names. */
const JSX_COLOR_PROPS = new Map([
  ["color", "color"],
  ["background", "background"],
  ["backgroundColor", "background-color"],
  ["backgroundImage", "background-image"],
  ["border", "border"],
  ["borderColor", "border-color"],
  ["borderTop", "border-top"],
  ["borderRight", "border-right"],
  ["borderBottom", "border-bottom"],
  ["borderLeft", "border-left"],
  ["borderTopColor", "border-top-color"],
  ["borderRightColor", "border-right-color"],
  ["borderBottomColor", "border-bottom-color"],
  ["borderLeftColor", "border-left-color"],
  ["outline", "outline"],
  ["outlineColor", "outline-color"],
  ["boxShadow", "box-shadow"],
  ["textShadow", "text-shadow"],
  ["fill", "fill"],
  ["stroke", "stroke"],
  ["caretColor", "caret-color"],
  ["accentColor", "accent-color"],
  ["textDecorationColor", "text-decoration-color"],
])

/** CSS custom property prefixes injected at run time by frameworks or the browser. */
const RUNTIME_VAR_PREFIX = /^--(tw|radix|de|webkit|moz)-/

/** Generic role words used only to break ties when two tokens share one exact color. */
const PROPERTY_ROLE_PATTERNS = [
  {
    props: /^(?:background|background-color|background-image)$/,
    names: /(?:^|[-_])(bg|background|surface|ground|canvas|paper|card|panel|raised|sunken|fill|container|well|track|sheet|stage)(?:[-_]|$)/i,
  },
  {
    props: /^(?:color|caret-color|text-decoration-color|text-fill-color|-webkit-text-fill-color)$/,
    names: /(?:^|[-_])(text|ink|fg|foreground|on|label|copy|heading|title|body|muted|dim|placeholder|link)(?:[-_]|$)/i,
  },
  {
    props: /^(?:border|border-color|border-(?:top|right|bottom|left|inline|block)(?:-(?:start|end|color))?|outline|outline-color|column-rule|column-rule-color)$/,
    names: /(?:^|[-_])(border|line|outline|stroke|divider|hairline|ring|rule|separator|edge)(?:[-_]|$)/i,
  },
  {
    props: /^(?:box-shadow|text-shadow|filter)$/,
    names: /(?:^|[-_])(shadow|cast|elevation|scrim|glow)(?:[-_]|$)/i,
  },
]

const COLOR_FUNCTIONS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
])

const PAINT_CONTAINER_FUNCTIONS = new Set([
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
  "drop-shadow",
  "color-mix",
])

const THEME_SELECTOR_HINT =
  /(?:^|[\s,>+~])(?::root|html|body|:host|\.dark|\.light|\[data-(?:theme|palette|mode|color-scheme|appearance)\b|\[theme\b)/i

/** True when a stylesheet or script looks like a minified build artifact. */
function looksMinified(text) {
  const sample = text.slice(0, 8192)
  if (!sample) return false
  const lines = sample.split("\n")
  for (const line of lines) {
    if (line.length > 1000) return true
  }
  return sample.length > 2000 && sample.length / lines.length > 400
}

function isSkippedSourceName(name) {
  return /\.(min|bundle|chunk)\.(css|js|mjs)$/i.test(name) || /\.(test|spec)\.[a-z0-9]+$/i.test(name)
}

/* ---------- Perceptual color math (sRGB <-> OKLab, zero dependencies) ---------- */

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function linearToSrgb(c) {
  const clamped = Math.min(1, Math.max(0, c))
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055
}

function rgbToOklab(r, g, b) {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    okA: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    okB: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

function oklabToRgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return {
    r: linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  }
}

function makeColor(r, g, b, a = 1, lab = null) {
  if (![r, g, b, a].every(Number.isFinite)) return null
  const cr = Math.min(1, Math.max(0, r))
  const cg = Math.min(1, Math.max(0, g))
  const cb = Math.min(1, Math.max(0, b))
  const ca = Math.min(1, Math.max(0, a))
  const ok = lab ?? rgbToOklab(cr, cg, cb)
  return { r: cr, g: cg, b: cb, a: ca, L: ok.L, okA: ok.okA, okB: ok.okB }
}

function parseAlpha(token) {
  if (token === undefined || token === null) return 1
  const text = token.trim()
  if (text.endsWith("%")) {
    const n = Number.parseFloat(text.slice(0, -1))
    return Number.isFinite(n) ? n / 100 : Number.NaN
  }
  return Number.parseFloat(text)
}

function parseAngleDeg(token) {
  const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|grad|turn)?$/i.exec(token.trim())
  if (!match) return Number.NaN
  const value = Number.parseFloat(match[1])
  const unit = (match[2] ?? "deg").toLowerCase()
  if (unit === "rad") return (value * 180) / Math.PI
  if (unit === "grad") return value * 0.9
  if (unit === "turn") return value * 360
  return value
}

/** Parse a CSS color literal (hex, rgb/rgba, hsl/hsla, oklab/oklch, color(), color-mix) into RGBA + OKLab. */
function parseCssColor(raw, depth = 0) {
  if (!raw || depth > 3) return null
  const text = String(raw).trim()
  if (!text || text.length > 200 || /\bvar\(|\bcalc\(|\bfrom\b/i.test(text)) return null
  const lower = text.toLowerCase()
  if (lower === "white") return makeColor(1, 1, 1, 1)
  if (lower === "black") return makeColor(0, 0, 0, 1)
  if (lower === "transparent") return makeColor(0, 0, 0, 0)

  if (text.startsWith("#")) {
    const hex = text.slice(1)
    if (!/^[0-9a-f]+$/i.test(hex)) return null
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16) / 255
      const g = Number.parseInt(hex[1] + hex[1], 16) / 255
      const b = Number.parseInt(hex[2] + hex[2], 16) / 255
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1
      return makeColor(r, g, b, a)
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16) / 255
      const g = Number.parseInt(hex.slice(2, 4), 16) / 255
      const b = Number.parseInt(hex.slice(4, 6), 16) / 255
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
      return makeColor(r, g, b, a)
    }
    return null
  }

  const fnMatch = /^([a-z-]+)\(([\s\S]+)\)$/i.exec(text)
  if (!fnMatch) return null
  const fn = fnMatch[1].toLowerCase()
  const body = fnMatch[2].trim()

  if (fn === "rgb" || fn === "rgba") {
    const slash = body.split("/")
    if (slash.length > 2) return null
    const channels = slash[0].includes(",")
      ? slash[0].split(",").map((part) => part.trim()).filter(Boolean)
      : slash[0].trim().split(/\s+/).filter(Boolean)
    if (channels.length < 3 || channels.length > 4) return null
    const alphaRaw = slash.length === 2 ? slash[1] : channels[3]
    const toChan = (tok) => {
      if (tok.endsWith("%")) return Number.parseFloat(tok.slice(0, -1)) / 100
      return Number.parseFloat(tok) / 255
    }
    return makeColor(toChan(channels[0]), toChan(channels[1]), toChan(channels[2]), parseAlpha(alphaRaw))
  }

  if (fn === "hsl" || fn === "hsla") {
    const slash = body.split("/")
    if (slash.length > 2) return null
    const parts = slash[0].includes(",")
      ? slash[0].split(",").map((part) => part.trim()).filter(Boolean)
      : slash[0].trim().split(/\s+/).filter(Boolean)
    if (parts.length < 3 || parts.length > 4) return null
    const h = ((parseAngleDeg(parts[0]) % 360) + 360) % 360
    const s = Number.parseFloat(parts[1]) / 100
    const l = Number.parseFloat(parts[2]) / 100
    const a = parseAlpha(slash.length === 2 ? slash[1] : parts[3])
    if (![h, s, l, a].every(Number.isFinite)) return null
    const c = (1 - Math.abs(2 * l - 1)) * s
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
    const m = l - c / 2
    let r = 0
    let g = 0
    let b = 0
    if (h < 60) [r, g, b] = [c, x, 0]
    else if (h < 120) [r, g, b] = [x, c, 0]
    else if (h < 180) [r, g, b] = [0, c, x]
    else if (h < 240) [r, g, b] = [0, x, c]
    else if (h < 300) [r, g, b] = [x, 0, c]
    else [r, g, b] = [c, 0, x]
    return makeColor(r + m, g + m, b + m, a)
  }

  if (fn === "oklab" || fn === "oklch") {
    const slash = body.split("/")
    if (slash.length > 2) return null
    const parts = slash[0].trim().split(/\s+/).filter(Boolean)
    if (parts.length !== 3) return null
    const rawL = parts[0].endsWith("%") ? Number.parseFloat(parts[0]) / 100 : Number.parseFloat(parts[0])
    const alpha = parseAlpha(slash[1])
    let okA
    let okB
    if (fn === "oklab") {
      okA = parts[1].endsWith("%") ? (Number.parseFloat(parts[1]) / 100) * 0.4 : Number.parseFloat(parts[1])
      okB = parts[2].endsWith("%") ? (Number.parseFloat(parts[2]) / 100) * 0.4 : Number.parseFloat(parts[2])
    } else {
      const chroma = parts[1].endsWith("%") ? (Number.parseFloat(parts[1]) / 100) * 0.4 : Number.parseFloat(parts[1])
      const hue = (parseAngleDeg(parts[2]) * Math.PI) / 180
      okA = chroma * Math.cos(hue)
      okB = chroma * Math.sin(hue)
    }
    if (![rawL, okA, okB, alpha].every(Number.isFinite)) return null
    const rgb = oklabToRgb(rawL, okA, okB)
    return makeColor(rgb.r, rgb.g, rgb.b, alpha, { L: rawL, okA, okB })
  }

  if (fn === "color") {
    const slash = body.split("/")
    if (slash.length > 2) return null
    const parts = slash[0].trim().split(/\s+/).filter(Boolean)
    if (parts.length !== 4) return null
    const space = parts[0].toLowerCase()
    const parseUnit = (tok) => (tok.endsWith("%") ? Number.parseFloat(tok) / 100 : Number.parseFloat(tok))
    const c1 = parseUnit(parts[1])
    const c2 = parseUnit(parts[2])
    const c3 = parseUnit(parts[3])
    const alpha = parseAlpha(slash[1])
    if (space === "srgb") return makeColor(c1, c2, c3, alpha)
    if (space === "display-p3") {
      const lr = srgbToLinear(c1)
      const lg = srgbToLinear(c2)
      const lb = srgbToLinear(c3)
      const sr = 1.2249401 * lr - 0.2249404 * lg
      const sg = -0.0420569 * lr + 1.0420571 * lg
      const sb = -0.0196376 * lr - 0.0786361 * lg + 1.0982735 * lb
      return makeColor(linearToSrgb(sr), linearToSrgb(sg), linearToSrgb(sb), alpha)
    }
    return null
  }

  if (fn === "color-mix") {
    // Evaluate simple 2-color sRGB mixes so token definitions like
    // `color-mix(in srgb, #ffffff 10%, transparent)` match raw rgba() literals.
    const parts = splitTopLevelCommas(body)
    if (parts.length !== 3 || !/^in\s+srgb\b/i.test(parts[0].trim())) return null
    const parseMixArg = (arg) => {
      const pctMatch = /(?:^|\s)(\d+(?:\.\d+)?)%(?:\s|$)/.exec(arg)
      const pct = pctMatch ? Number.parseFloat(pctMatch[1]) / 100 : null
      const colorStr = pctMatch ? arg.replace(pctMatch[0], " ").trim() : arg.trim()
      return { color: parseCssColor(colorStr, depth + 1), pct }
    }
    const left = parseMixArg(parts[1])
    const right = parseMixArg(parts[2])
    if (!left.color || !right.color) return null
    let p1 = left.pct
    let p2 = right.pct
    if (p1 === null && p2 === null) {
      p1 = 0.5
      p2 = 0.5
    } else if (p1 === null) {
      p1 = 1 - p2
    } else if (p2 === null) {
      p2 = 1 - p1
    }
    const sum = p1 + p2
    if (sum <= 0) return null
    const alphaMul = sum < 1 ? sum : 1
    const w1 = p1 / sum
    const w2 = p2 / sum
    const mixedA = (left.color.a * w1 + right.color.a * w2) * alphaMul
    if (mixedA <= 0) return makeColor(0, 0, 0, 0)
    const premul = (c1, c2) => (c1 * left.color.a * w1 + c2 * right.color.a * w2) / (left.color.a * w1 + right.color.a * w2)
    return makeColor(
      premul(left.color.r, right.color.r),
      premul(left.color.g, right.color.g),
      premul(left.color.b, right.color.b),
      mixedA
    )
  }

  return null
}

function splitTopLevelCommas(text) {
  const parts = []
  let depth = 0
  let quote = ""
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === "\\") i += 1
      else if (ch === quote) quote = ""
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === "(") depth += 1
    else if (ch === ")") depth = Math.max(0, depth - 1)
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function isExactColorMatch(a, b) {
  return (
    Math.abs(a.r - b.r) <= 0.004 &&
    Math.abs(a.g - b.g) <= 0.004 &&
    Math.abs(a.b - b.b) <= 0.004 &&
    Math.abs(a.a - b.a) <= 0.005
  )
}

function colorMetric(a, b) {
  const deltaE = Math.hypot(a.L - b.L, a.okA - b.okA, a.okB - b.okB)
  const deltaA = Math.abs(a.a - b.a)
  return { deltaE, deltaA, score: Math.hypot(deltaE, deltaA * 0.8) }
}

function propertyRoleIndex(property) {
  if (!property) return -1
  const lower = property.toLowerCase()
  return PROPERTY_ROLE_PATTERNS.findIndex((entry) => entry.props.test(lower))
}

/** True when a token's name explicitly claims a different CSS role than `property`. */
function conflictsWithPropertyRole(cssVar, property) {
  const propIdx = propertyRoleIndex(property)
  if (propIdx === -1) return false
  if (PROPERTY_ROLE_PATTERNS[propIdx].names.test(cssVar)) return false
  return PROPERTY_ROLE_PATTERNS.some((entry, idx) => idx !== propIdx && entry.names.test(cssVar))
}

/**
 * Match a raw color literal against the project's color tokens.
 *
 * Returns a single replacement ONLY when there is one unambiguous CSS custom
 * property token matching it (exact match, property-role disambiguated exact
 * match, or one clearly isolated near-identical token in the same opacity
 * class) whose name does not conflict with the CSS property's role. Ambiguous
 * ties or cross-role matches return `Nearest:` with no auto-fix.
 */
function matchColorToken(parsed, property, colorTokens, rawVarValues = null) {
  const roleIdx = propertyRoleIndex(property)
  const roleRe = roleIdx === -1 ? null : PROPERTY_ROLE_PATTERNS[roleIdx].names
  const exactByVar = new Map()
  const rankedByVar = new Map()

  for (const token of colorTokens) {
    if (!token.cssVar) continue
    const m = colorMetric(parsed, token.color)
    const exact = isExactColorMatch(parsed, token.color)
    if (exact && !exactByVar.has(token.cssVar)) {
      exactByVar.set(token.cssVar, token)
    }
    const prev = rankedByVar.get(token.cssVar)
    if (!prev || m.score < prev.score) {
      rankedByVar.set(token.cssVar, { token, ...m })
    }
  }

  let exactList = [...exactByVar.values()]
  // In a tiered design system (`--foreground: var(--base-ink)`), prefer the
  // higher-tier semantic alias over the primitive it directly references.
  if (exactList.length > 1 && rawVarValues) {
    const aliasedPrimitives = new Set()
    for (const token of exactList) {
      const raw = rawVarValues.get(token.cssVar)
      if (!raw) continue
      const ref = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[\s\S]*)?\)$/.exec(raw.trim())
      if (ref && exactByVar.has(ref[1]) && ref[1] !== token.cssVar) {
        aliasedPrimitives.add(ref[1])
      }
    }
    const semantic = exactList.filter((token) => !aliasedPrimitives.has(token.cssVar))
    if (semantic.length > 0) exactList = semantic
  }
  if (exactList.length === 1) {
    if (conflictsWithPropertyRole(exactList[0].cssVar, property)) {
      return { kind: "nearest", tokens: exactList }
    }
    return { kind: "exact", token: exactList[0] }
  }
  if (exactList.length > 1) {
    if (roleRe) {
      const roleMatched = exactList.filter((token) => roleRe.test(token.cssVar))
      if (roleMatched.length === 1) return { kind: "exact", token: roleMatched[0] }
      if (roleMatched.length > 1) return { kind: "nearest", tokens: roleMatched.slice(0, 3) }
    }
    const compatible = exactList.filter((token) => !conflictsWithPropertyRole(token.cssVar, property))
    if (compatible.length === 1) return { kind: "exact", token: compatible[0] }
    return { kind: "nearest", tokens: (compatible.length ? compatible : exactList).slice(0, 3) }
  }

  const candidates = [...rankedByVar.values()]
    .filter((entry) => entry.deltaE <= 0.08 && entry.deltaA <= 0.16)
    .sort((left, right) => {
      const leftBias = roleRe && roleRe.test(left.token.cssVar) ? -0.004 : conflictsWithPropertyRole(left.token.cssVar, property) ? 0.012 : 0
      const rightBias = roleRe && roleRe.test(right.token.cssVar) ? -0.004 : conflictsWithPropertyRole(right.token.cssVar, property) ? 0.012 : 0
      return left.score + leftBias - (right.score + rightBias)
    })

  if (candidates.length === 0) return { kind: "none", tokens: [] }

  const best = candidates[0]
  const second = candidates[1]
  const sameOpacityClass = (parsed.a >= 0.995) === (best.token.color.a >= 0.995)
  const isolated =
    sameOpacityClass &&
    !conflictsWithPropertyRole(best.token.cssVar, property) &&
    best.deltaE <= 0.015 &&
    best.deltaA <= 0.025 &&
    (!second || second.score > best.score * 2 + 0.008)
  if (isolated) return { kind: "near-exact", token: best.token }

  return { kind: "nearest", tokens: candidates.slice(0, 3).map((entry) => entry.token) }
}

function formatRawColorMessage(literal, match) {
  if (match.kind === "exact") {
    return `"${literal}" is a hard-coded color matching ${match.token.cssVar} (${match.token.raw}). Use var(${match.token.cssVar}).`
  }
  if (match.kind === "near-exact") {
    return `"${literal}" is a hard-coded color, almost identical to ${match.token.cssVar} (${match.token.raw}). Use var(${match.token.cssVar}).`
  }
  if (match.kind === "nearest" && match.tokens.length > 0) {
    const list = match.tokens.map((token) => token.cssVar).join(", ")
    return `"${literal}" is a hard-coded color with no single token match. Nearest: ${list}.`
  }
  return `"${literal}" is a hard-coded color with no matching token.`
}

// Reusable scratch rows for bounded Levenshtein so typo checks do not allocate
// two JS arrays per candidate comparison.
let levPrev = new Int32Array(256)
let levCurr = new Int32Array(256)

/** Bounded Levenshtein edit distance for token typo suggestions. */
function editDistance(a, b, maxDist = 4) {
  const alen = a.length
  const blen = b.length
  if (Math.abs(alen - blen) > maxDist) return maxDist + 1
  if (blen + 1 > levPrev.length) {
    const cap = Math.max(blen + 1, levPrev.length * 2)
    levPrev = new Int32Array(cap)
    levCurr = new Int32Array(cap)
  }
  let prev = levPrev
  let curr = levCurr
  for (let j = 0; j <= blen; j += 1) prev[j] = j
  for (let i = 1; i <= alen; i += 1) {
    curr[0] = i
    let rowMin = i
    const ac = a.charCodeAt(i - 1)
    for (let j = 1; j <= blen; j += 1) {
      const cost = ac === b.charCodeAt(j - 1) ? 0 : 1
      const del = prev[j] + 1
      const ins = curr[j - 1] + 1
      const sub = prev[j - 1] + cost
      const val = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub)
      curr[j] = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return maxDist + 1
    const swap = prev
    prev = curr
    curr = swap
  }
  return prev[blen]
}

/**
 * Length-bucketed, memoized typo suggester over one run's declared token set.
 * Avoids O(U × D) repeated lowercase + full-set Levenshtein scans on large
 * Tailwind v4 / enterprise token scales (~150x faster).
 */
function createTokenSuggester(declaredVars) {
  const buckets = new Map()
  for (const candidate of declaredVars) {
    const len = candidate.length
    let list = buckets.get(len)
    if (!list) {
      list = []
      buckets.set(len, list)
    }
    list.push({ orig: candidate, lower: candidate.toLowerCase() })
  }
  const memo = new Map()
  return (missing) => {
    const hit = memo.get(missing)
    if (hit !== undefined) return hit
    const maxDist = missing.length >= 16 ? 3 : 2
    const lower = missing.toLowerCase()
    const len = lower.length
    let best = null
    let bestDist = maxDist + 1
    let tied = false
    for (let l = len - maxDist; l <= len + maxDist; l += 1) {
      const list = buckets.get(l)
      if (!list) continue
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i]
        const d = editDistance(lower, entry.lower, maxDist)
        if (d < bestDist) {
          bestDist = d
          best = entry.orig
          tied = false
        } else if (d === bestDist && d <= maxDist) {
          tied = true
        }
      }
    }
    let result = null
    if (best && !tied && bestDist <= maxDist) {
      const ratio = bestDist / Math.max(lower.length, best.length)
      if (ratio <= 0.25) result = best
    }
    memo.set(missing, result)
    return result
  }
}

const suggesterBySet = new WeakMap()

/** Suggest a single declared token when `missing` looks like a clear typo of it. */
export function suggestDeclaredToken(missing, declaredVars) {
  if (declaredVars instanceof Set) {
    let entry = suggesterBySet.get(declaredVars)
    if (!entry || entry.size !== declaredVars.size) {
      entry = { size: declaredVars.size, fn: createTokenSuggester(declaredVars) }
      suggesterBySet.set(declaredVars, entry)
    }
    return entry.fn(missing)
  }
  return createTokenSuggester(declaredVars)(missing)
}

/* ---------- Scanning CSS values for raw colors & var() references ---------- */

function matchingParenEnd(text, openIndex) {
  let depth = 0
  let quote = ""
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === "\\") i += 1
      else if (ch === quote) quote = ""
      continue
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2)
      if (close === -1) return text.length - 1
      i = close + 1
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === "(") depth += 1
    else if (ch === ")") {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** Every raw color literal inside a CSS value, skipping var(), url(), strings, comments, and alpha=0. */
function findRawColorsInCssValue(value, baseOffset = 0, out = []) {
  let quote = ""
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (quote) {
      if (ch === "\\") i += 1
      else if (ch === quote) quote = ""
      continue
    }
    if (ch === "/" && value[i + 1] === "*") {
      const close = value.indexOf("*/", i + 2)
      if (close === -1) break
      i = close + 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === "#" && (i === 0 || !/[A-Za-z0-9_-]/.test(value[i - 1]))) {
      const hex = /^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F_-])/.exec(
        value.slice(i)
      )
      if (hex) {
        const parsed = parseCssColor(hex[0])
        if (parsed && parsed.a > 0) {
          out.push({ start: baseOffset + i, end: baseOffset + i + hex[0].length, text: hex[0], parsed })
        }
        i += hex[0].length - 1
        continue
      }
    }
    if (/[a-zA-Z-]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_-]/.test(value[i - 1]))) {
      let j = i
      while (j < value.length && /[a-zA-Z0-9-]/.test(value[j])) j += 1
      if (value[j] === "(") {
        const end = matchingParenEnd(value, j)
        if (end === -1) continue
        const fn = value.slice(i, j).toLowerCase()
        if (fn === "var" || fn === "url" || fn === "attr" || fn === "env") {
          i = end
          continue
        }
        const whole = value.slice(i, end + 1)
        if (COLOR_FUNCTIONS.has(fn)) {
          if (!/\bvar\(/i.test(whole)) {
            const parsed = parseCssColor(whole)
            if (parsed && parsed.a > 0) {
              out.push({ start: baseOffset + i, end: baseOffset + end + 1, text: whole, parsed })
            }
          }
          i = end
          continue
        }
        if (PAINT_CONTAINER_FUNCTIONS.has(fn)) {
          if (fn === "color-mix" && /\bvar\(/i.test(whole)) {
            i = end
            continue
          }
          findRawColorsInCssValue(value.slice(j + 1, end), baseOffset + j + 1, out)
          i = end
          continue
        }
      }
    }
  }
  return out
}

/** Every `var(--token)` reference inside a CSS value, recursing into fallbacks. */
function findVarReferencesInCssValue(value, baseOffset = 0, out = []) {
  let quote = ""
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (quote) {
      if (ch === "\\") i += 1
      else if (ch === quote) quote = ""
      continue
    }
    if (ch === "/" && value[i + 1] === "*") {
      const close = value.indexOf("*/", i + 2)
      if (close === -1) break
      i = close + 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (
      (ch === "u" || ch === "U") &&
      /^url\(/i.test(value.slice(i, i + 4)) &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(value[i - 1]))
    ) {
      const end = matchingParenEnd(value, i + 3)
      if (end !== -1) {
        i = end
        continue
      }
    }
    if (
      (ch === "v" || ch === "V") &&
      /^var\(/i.test(value.slice(i, i + 4)) &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(value[i - 1]))
    ) {
      const end = matchingParenEnd(value, i + 3)
      if (end === -1) continue
      const inner = value.slice(i + 4, end)
      const match = /^(\s*)(--[A-Za-z0-9_-]+)\s*(,?[\s\S]*)$/.exec(inner)
      if (match) {
        const nameStart = baseOffset + i + 4 + match[1].length
        const nameEnd = nameStart + match[2].length
        const tail = match[3]
        const hasFallback = tail.startsWith(",") && tail.slice(1).trim().length > 0
        out.push({ name: match[2], start: nameStart, end: nameEnd, hasFallback })
        if (hasFallback) {
          const commaIndex = inner.indexOf(",", match[1].length + match[2].length)
          if (commaIndex !== -1) {
            findVarReferencesInCssValue(
              inner.slice(commaIndex + 1),
              baseOffset + i + 4 + commaIndex + 1,
              out
            )
          }
        }
      }
      i = end
    }
  }
  return out
}

/** Parse DESIGN.md YAML frontmatter (`colors`, `rounded`, `spacing`) when present. */
async function readDesignMdFrontmatter(projectRoot) {
  const candidate = path.join(projectRoot, "DESIGN.md")
  const safe = resolveInsideProject(projectRoot, candidate)
  if (!safe) return null
  const text = await readTextIfPresent(safe, 256 * 1024)
  if (!text) return null
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!fm) return null
  const out = { colors: [], radii: [], spacing: [] }
  let section = null
  for (const rawLine of fm[1].split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "")
    if (!line.trim()) continue
    const top = /^([a-zA-Z0-9_-]+)\s*:\s*$/.exec(line)
    if (top) {
      const key = top[1].toLowerCase()
      section = key === "colors" || key === "color" ? "colors" : key === "rounded" || key === "radius" || key === "radii" ? "radii" : key === "spacing" || key === "space" ? "spacing" : null
      continue
    }
    if (!section) continue
    const item = /^  ([a-zA-Z0-9_-]+)\s*:\s*(.+)$/.exec(line)
    if (!item) continue
    const value = item[2].trim().replace(/^["']|["']$/g, "")
    if (value && !value.startsWith("{")) out[section].push({ name: item[1], value })
  }
  const total = out.colors.length + out.radii.length + out.spacing.length
  return total > 0 ? out : null
}

/** Parse a CSS length in px or rem/em into px, or null. */
function lengthToPx(raw) {
  const match = /^(\d+(?:\.\d+)?|\.\d+)(px|rem|em)?$/i.exec(String(raw ?? "").trim())
  if (!match) return null
  const n = Number.parseFloat(match[1])
  if (!Number.isFinite(n)) return null
  const unit = (match[2] ?? "px").toLowerCase()
  if (unit === "px") return Math.round(n * 100) / 100
  if (unit === "rem" || unit === "em") return Math.round(n * 16 * 100) / 100
  return null
}

/** Walk project source files under a bounded budget, pipelining directory reads. */
async function collectProjectFiles(projectRoot, { maxFiles = MAX_BUILT_IN_FILES, filter, dirs = null } = {}) {
  const files = []
  const listDir = (dir) => fs.readdir(dir, { withFileTypes: true }).catch(() => null)
  const walk = async (dir, listing) => {
    if (files.length >= maxFiles) return
    const entries = await listing
    if (!entries) return
    if (dirs) {
      const stamp = stampDir(dir)
      if (stamp) dirs.push(stamp)
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const subdirs = []
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      if (entry.isDirectory() && !BUILT_IN_SKIP_DIRS.has(entry.name)) {
        const full = path.join(dir, entry.name)
        subdirs.push([full, listDir(full)])
      }
    }
    let subIdx = 0
    for (const entry of entries) {
      if (files.length >= maxFiles) return
      if (entry.name.startsWith(".")) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (BUILT_IN_SKIP_DIRS.has(entry.name)) continue
        const pair = subdirs[subIdx++]
        await walk(pair[0], pair[1])
        continue
      }
      if (!entry.isFile() || isSkippedSourceName(entry.name)) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (filter && !filter(ext, entry.name)) continue
      files.push({ full, ext, name: entry.name })
    }
  }
  await walk(projectRoot, listDir(projectRoot))
  return files
}

/** Resolve a bare npm `@import "pkg/path.css"` from a stylesheet to its real path inside node_modules. */
function resolvePackageImport(projectRoot, specifier) {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) {
    return null
  }
  try {
    return projectRequire(projectRoot).resolve(specifier)
  } catch {
    return null
  }
}

/** Read enabled libraries from either the live store or `libraries.json` in `stateDir`. */
async function readEnabledLibraries(librariesStore, stateDir) {
  if (librariesStore && typeof librariesStore.list === "function") {
    try {
      const payload = await librariesStore.list()
      return (payload?.libraries ?? []).filter((entry) => entry && entry.enabled !== false)
    } catch {
      return []
    }
  }
  if (!stateDir) return []
  const raw = await readTextIfPresent(path.join(stateDir, "libraries.json"), 4 * 1024 * 1024)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    const rows = Array.isArray(parsed?.libraries) ? parsed.libraries : []
    return rows.filter((entry) => entry && entry.enabled !== false)
  } catch {
    return []
  }
}

function catalogTokenCount(catalog) {
  if (!catalog || typeof catalog !== "object") return 0
  return (
    (catalog.colors?.length ?? 0) +
    (catalog.spacing?.length ?? 0) +
    (catalog.radii?.length ?? 0) +
    (catalog.textStyles?.length ?? 0) +
    (catalog.effects?.length ?? 0)
  )
}

/**
 * Fast, bounded check for `describeTools()`: does this project have any design
 * tokens the built-in checker can audit against?
 */
async function probeBuiltInTokens(projectRoot, { config, librariesStore, rootEntries } = {}) {
  const enabledLibs = await readEnabledLibraries(librariesStore, config?.stateDir)
  const tokenLibs = enabledLibs.filter(
    (entry) =>
      catalogTokenCount(entry.catalog) > 0 ||
      (entry.source?.kind === "css" && typeof entry.source?.path === "string")
  )
  if (tokenLibs.length > 0) {
    const first = tokenLibs[0].source?.path || tokenLibs[0].name
    const reason =
      tokenLibs.length === 1
        ? `Using enabled library ${first}.`
        : `Using ${tokenLibs.length} enabled libraries (${first} and ${tokenLibs.length - 1} more).`
    return { available: true, reason, source: first }
  }

  if (catalogTokenCount(config?.designSystem?.catalog) > 0) {
    const from = config.designSystem.detectedFrom?.[0] ?? "designSystem config"
    return { available: true, reason: `Tokens from ${from}.`, source: from }
  }

  const detected = detectHostDesignSystem(projectRoot)
  if (detected.detectedFrom.length > 0) {
    return {
      available: true,
      reason: `Tokens from ${detected.detectedFrom[0]}.`,
      source: detected.detectedFrom[0],
    }
  }

  const designMd = await readDesignMdFrontmatter(projectRoot)
  if (designMd && designMd.colors.length >= 2) {
    return { available: true, reason: "Tokens from DESIGN.md.", source: "DESIGN.md" }
  }

  // Bounded fast probe over project stylesheets and HTML files for CSS custom properties.
  const list = (dir) => fs.readdir(dir, { withFileTypes: true }).catch(() => null)
  let probed = 0
  const walk = async (dir, listing) => {
    if (probed >= MAX_TOKEN_PROBE_FILES) return null
    const entries = Array.isArray(listing) ? listing : await listing
    if (!entries) return null
    const dirs = []
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      if (entry.isDirectory()) {
        if (!BUILT_IN_SKIP_DIRS.has(entry.name)) dirs.push(entry.name)
        continue
      }
      if (!entry.isFile() || isSkippedSourceName(entry.name)) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!STYLESHEET_EXTENSIONS.has(ext) && !TEMPLATE_EXTENSIONS.has(ext)) continue
      probed += 1
      if (probed > MAX_TOKEN_PROBE_FILES) return null
      const full = path.join(dir, entry.name)
      const head = await readTextIfPresent(full, 64 * 1024)
      if (head === null || looksMinified(head)) continue
      const defs = head.match(/--[a-zA-Z0-9_-]+\s*:/g)
      if (defs && defs.length >= 2) {
        const rel = projectRelative(projectRoot, full) ?? entry.name
        return { available: true, reason: `Tokens from ${rel}.`, source: rel }
      }
    }
    for (const name of dirs) {
      const found = await walk(path.join(dir, name), list(path.join(dir, name)))
      if (found) return found
    }
    return null
  }
  const found = await walk(projectRoot, rootEntries ?? list(projectRoot))
  if (found) return found

  return {
    available: false,
    reason: "No design tokens found. Add a library above or define CSS custom properties.",
    source: null,
  }
}

/** Best-effort DOM selector from static `id` or `class`/`className` attributes on an HTML/JSX tag. */
function selectorFromTagAttrs(attrs) {
  const idMatch = /\bid\s*=\s*(?:"([A-Za-z_][A-Za-z0-9_-]*)"|'([A-Za-z_][A-Za-z0-9_-]*)')/.exec(attrs)
  if (idMatch) return `#${idMatch[1] ?? idMatch[2]}`
  const clsMatch = /\bclass(?:Name)?\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(attrs)
  if (clsMatch) {
    const classes = (clsMatch[1] ?? clsMatch[2])
      .trim()
      .split(/\s+/)
      .filter((token) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(token))
      .slice(0, 2)
    if (classes.length > 0) return classes.map((c) => `.${c}`).join("")
  }
  return null
}

/**
 * Comment-aware extraction of JSX Tailwind candidate strings (`-[`) and
 * `style={{ ... }}` color/var declarations, cached once per file `mtimeMs:size:ino`.
 */
function extractJsxAuditParts(text) {
  const twChunks = []
  const styleProps = []
  if (!text.includes("-[") && !text.includes("style")) {
    return { twChunks, styleProps }
  }
  const templateBraces = []
  const scanTemplateTail = (fromIndex) => {
    let j = fromIndex
    while (j < text.length) {
      const c = text[j]
      if (c === "\\") {
        j += 2
        continue
      }
      if (c === "$" && text[j + 1] === "{") {
        const chunk = text.slice(fromIndex, j)
        if (chunk.includes("-[")) twChunks.push({ chunk, offset: fromIndex })
        templateBraces.push(1)
        return j + 2
      }
      if (c === "`") {
        const chunk = text.slice(fromIndex, j)
        if (chunk.includes("-[")) twChunks.push({ chunk, offset: fromIndex })
        return j + 1
      }
      j += 1
    }
    return j
  }

  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2)
      i = nl === -1 ? text.length : nl + 1
      continue
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2)
      i = close === -1 ? text.length : close + 2
      continue
    }
    if (templateBraces.length > 0) {
      if (ch === "{") {
        templateBraces[templateBraces.length - 1] += 1
        i += 1
        continue
      }
      if (ch === "}") {
        templateBraces[templateBraces.length - 1] -= 1
        if (templateBraces[templateBraces.length - 1] === 0) {
          templateBraces.pop()
          i = scanTemplateTail(i + 1)
          continue
        }
        i += 1
        continue
      }
    }
    if (ch === "s" && /^style\s*=\s*\{\{/.test(text.slice(i, i + 20)) && (i === 0 || !/[A-Za-z0-9_$]/.test(text[i - 1]))) {
      const open = text.indexOf("{{", i)
      let depth = 0
      let end = open
      let q = ""
      while (end < text.length) {
        const c = text[end]
        if (q) {
          if (c === "\\") end += 2
          else {
            if (c === q) q = ""
            end += 1
          }
          continue
        }
        if (c === "/" && text[end + 1] === "/") {
          const nl = text.indexOf("\n", end + 2)
          end = nl === -1 ? text.length : nl + 1
          continue
        }
        if (c === "/" && text[end + 1] === "*") {
          const close = text.indexOf("*/", end + 2)
          end = close === -1 ? text.length : close + 2
          continue
        }
        if (c === '"' || c === "'" || c === "`") {
          q = c
          end += 1
          continue
        }
        if (c === "{") depth += 1
        else if (c === "}") {
          depth -= 1
          if (depth === 0) break
        }
        end += 1
      }
      if (depth === 0 && end > open + 2) {
        const body = text.slice(open + 2, end - 1)
        const bodyOffset = open + 2
        const tagOpen = text.lastIndexOf("<", i)
        const tagClose = text.indexOf(">", end)
        const tagSlice =
          tagOpen !== -1 && i - tagOpen < 500 && tagClose !== -1 && tagClose - end < 500
            ? text.slice(tagOpen, tagClose + 1)
            : ""
        const selector = selectorFromTagAttrs(tagSlice)
        for (const propMatch of body.matchAll(/\b([a-zA-Z][a-zA-Z0-9]*)\s*:\s*("([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')/g)) {
          const cssProp = JSX_COLOR_PROPS.get(propMatch[1])
          const strVal = propMatch[3] ?? propMatch[4] ?? ""
          const quoteOffset = bodyOffset + propMatch.index + propMatch[0].indexOf(propMatch[2]) + 1
          styleProps.push({ propName: propMatch[1], cssProp, strVal, quoteOffset, selector })
        }
        i = end + 1
        continue
      }
    }
    if (ch === "`") {
      i = scanTemplateTail(i + 1)
      continue
    }
    if (ch === '"' || ch === "'") {
      const quoteChar = ch
      const contentStart = i + 1
      let j = contentStart
      while (j < text.length) {
        const c = text[j]
        if (c === "\\") {
          j += 2
          continue
        }
        if (c === quoteChar) {
          const chunk = text.slice(contentStart, j)
          if (chunk.includes("-[")) twChunks.push({ chunk, offset: contentStart })
          j += 1
          break
        }
        j += 1
      }
      i = j
      continue
    }
    i += 1
  }
  return { twChunks, styleProps }
}

const IMPORT_SPEC_RE = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')/g
const SCRIPT_DECL_VAR_RE = /setProperty\(\s*["'`](--[A-Za-z0-9_-]+)["'`]|["'](--[A-Za-z0-9_-]+)["']\s*:|(?:^|[\s"'`{;])(--[A-Za-z0-9_-]+)\s*:/gm
const HTML_DECL_VAR_RE = /["'](--[A-Za-z0-9_-]+)["']\s*[,:)]|style\s*=\s*["'][^"']*(--[A-Za-z0-9_-]+)\s*:/g

function parseProjectFileForTokens(full, ext, text, stamp) {
  if (text === null || looksMinified(text)) {
    return { kind: "skip", stamp, full, ext }
  }
  if (STYLESHEET_EXTENSIONS.has(ext)) {
    const usesTailwind = TAILWIND_DIRECTIVE.test(text)
    const pkgImportSpecs = []
    if (text.includes("@import")) {
      for (const match of text.matchAll(IMPORT_SPEC_RE)) {
        const spec = (match[1] ?? match[2] ?? "").trim()
        if (spec) pkgImportSpecs.push(spec)
      }
    }
    const allowLineComments = ext === ".scss" || ext === ".sass" || ext === ".less"
    const scanned = scanCssText(text, { allowLineComments })
    const declaredVars = []
    const rawVarPairs = []
    if (text.includes("@property")) {
      for (const propMatch of text.matchAll(/@property\s+(--[A-Za-z0-9_-]+)/g)) {
        declaredVars.push(propMatch[1])
      }
    }
    for (const decl of scanned.declarations) {
      if (!decl.isCustomProp) continue
      declaredVars.push(decl.prop)
      rawVarPairs.push([decl.prop, decl.value, Boolean(decl.inTheme || THEME_SELECTOR_HINT.test(decl.selector ?? ""))])
    }
    return {
      kind: "css",
      stamp,
      full,
      ext,
      text,
      starts: null,
      fallbackIndex: null,
      usesTailwind,
      pkgImportSpecs,
      declaredVars,
      rawVarPairs,
      scanned,
    }
  }
  if (TEMPLATE_EXTENSIONS.has(ext)) {
    const usesTailwind = /tailwindcss/i.test(text) && /<script\b/i.test(text)
    const styleBlocks = extractHtmlStyleBlocks(text)
    const blockScans = styleBlocks.map((block) => ({
      block,
      scanned: scanCssText(block.text, { baseOffset: block.startOffset }),
    }))
    const declaredVars = []
    const rawVarPairs = []
    for (const { block, scanned } of blockScans) {
      if (block.text.includes("@property")) {
        for (const propMatch of block.text.matchAll(/@property\s+(--[A-Za-z0-9_-]+)/g)) {
          declaredVars.push(propMatch[1])
        }
      }
      for (const decl of scanned.declarations) {
        if (!decl.isCustomProp) continue
        declaredVars.push(decl.prop)
        rawVarPairs.push([decl.prop, decl.value, true])
      }
    }
    if (text.includes("--")) {
      for (const match of text.matchAll(HTML_DECL_VAR_RE)) {
        const name = match[1] ?? match[2]
        if (name) declaredVars.push(name)
      }
    }
    return {
      kind: "html",
      stamp,
      full,
      ext,
      text,
      starts: null,
      fallbackIndex: null,
      usesTailwind,
      declaredVars,
      rawVarPairs,
      blockScans,
    }
  }
  if (SCRIPT_EXTENSIONS.has(ext)) {
    const declaredVars = []
    if (text.includes("--") && (text.includes("setProperty") || /--[A-Za-z0-9_-]+["']?\s*:/.test(text))) {
      for (const match of text.matchAll(SCRIPT_DECL_VAR_RE)) {
        const name = match[1] ?? match[2] ?? match[3]
        if (name) declaredVars.push(name)
      }
    }
    const isJsx = JSX_EXTENSIONS.has(ext)
    const jsxParts = isJsx ? extractJsxAuditParts(text) : null
    return {
      kind: isJsx ? "jsx" : "script",
      stamp,
      full,
      ext,
      text,
      starts: null,
      fallbackIndex: null,
      declaredVars,
      jsxParts,
    }
  }
  return { kind: "skip", stamp, full, ext }
}

/** Collect token vocabulary and audit every stylesheet, template, and JSX/TSX file in the project. */
async function childTokens(projectRoot, context = {}, options = {}) {
  const deadlineAt = options.deadlineAt ?? Number.POSITIVE_INFINITY
  const checkDeadline = () => {
    if (Date.now() > deadlineAt) {
      throw new Error(`tokens did not finish within ${TOOL_DEADLINE_MS / 1000} seconds`)
    }
  }
  const cache = options.cache ?? null
  const fileCache = cache?.files ?? null
  const allDeclaredVars = new Set()
  const rawVarValues = new Map() // cssVar -> latest raw declaration value for alias settling
  const colorTokens = [] // { cssVar, raw, color }
  const seenColorKey = new Set()
  const radiusTokens = [] // { name, px, cssVar }
  const spacingTokens = [] // { name, px, cssVar }

  const addColorToken = (cssVar, raw, parsedColor = null) => {
    const color = parsedColor ?? parseCssColor(raw)
    if (!color || color.a <= 0) return
    const key = `${cssVar ?? ""}|${Math.round(color.r * 255)},${Math.round(color.g * 255)},${Math.round(color.b * 255)},${Math.round(color.a * 1000)}`
    if (seenColorKey.has(key)) return
    seenColorKey.add(key)
    colorTokens.push({ cssVar: cssVar || null, raw: String(raw).trim(), color })
  }

  const ingestCatalog = (catalog) => {
    if (!catalog || typeof catalog !== "object") return
    for (const entry of catalog.colors ?? []) {
      const cssVar = typeof entry.cssVar === "string" && entry.cssVar.startsWith("--") ? entry.cssVar : null
      if (cssVar) allDeclaredVars.add(cssVar)
      const candidates = []
      if (entry.values && typeof entry.values === "object") {
        for (const val of Object.values(entry.values)) {
          if (typeof val === "string") candidates.push(val)
        }
      }
      if (typeof entry.value === "string") candidates.push(entry.value)
      if (typeof entry.darkValue === "string") candidates.push(entry.darkValue)
      if (cssVar && candidates.length > 0 && !rawVarValues.has(cssVar)) rawVarValues.set(cssVar, candidates[0])
      for (const val of candidates) addColorToken(cssVar, val)
    }
    const numericPx = (entry) => {
      if (typeof entry.px === "number") return entry.px
      const raw = entry.values?.default ?? entry.value
      if (typeof raw === "number" && Number.isFinite(raw)) return raw
      return lengthToPx(raw)
    }
    for (const entry of catalog.radii ?? []) {
      const cssVar = typeof entry.cssVar === "string" && entry.cssVar.startsWith("--") ? entry.cssVar : null
      if (cssVar) allDeclaredVars.add(cssVar)
      const px = numericPx(entry)
      if (px !== null && entry.name && !radiusTokens.some((t) => t.name === String(entry.name) && t.cssVar === cssVar)) {
        radiusTokens.push({ name: String(entry.name), px, cssVar })
      }
    }
    for (const entry of catalog.spacing ?? []) {
      const cssVar = typeof entry.cssVar === "string" && entry.cssVar.startsWith("--") ? entry.cssVar : null
      if (cssVar) allDeclaredVars.add(cssVar)
      const px = numericPx(entry)
      if (px !== null && entry.name && !spacingTokens.some((t) => t.name === String(entry.name) && t.cssVar === cssVar)) {
        spacingTokens.push({ name: String(entry.name), px, cssVar })
      }
    }
    for (const group of ["textStyles", "effects", "motion", "breakpoints"]) {
      for (const entry of catalog[group] ?? []) {
        if (typeof entry?.cssVar === "string" && entry.cssVar.startsWith("--")) {
          allDeclaredVars.add(entry.cssVar)
        }
      }
    }
  }

  ingestCatalog(context.catalog)
  const extraCssPaths = new Set()
  for (const lib of context.libraries ?? []) {
    ingestCatalog(lib.catalog)
    if (lib.sourcePath && typeof lib.sourcePath === "string") {
      const abs = resolveInsideProject(projectRoot, path.resolve(projectRoot, lib.sourcePath))
      if (abs) extraCssPaths.add(abs)
    }
  }

  const detected = detectHostDesignSystem(projectRoot)
  for (const source of detected.cssSources) extraCssPaths.add(source)

  const designMd = await readDesignMdFrontmatter(projectRoot)
  if (designMd) {
    for (const entry of designMd.colors) addColorToken(null, entry.value)
    for (const entry of designMd.radii) {
      const px = lengthToPx(entry.value)
      if (px !== null) radiusTokens.push({ name: entry.name, px, cssVar: null })
    }
    for (const entry of designMd.spacing) {
      const px = lengthToPx(entry.value)
      if (px !== null) spacingTokens.push({ name: entry.name, px, cssVar: null })
    }
  }

  // Collect every project source file once (reusing dir-mtime-verified list on warm runs).
  let projectFiles
  if (cache?.fileList && dirsFresh(cache.fileList.dirs)) {
    projectFiles = cache.fileList.files
  } else {
    const dirs = []
    projectFiles = await collectProjectFiles(projectRoot, {
      maxFiles: MAX_BUILT_IN_FILES,
      filter: (ext) => STYLESHEET_EXTENSIONS.has(ext) || TEMPLATE_EXTENSIONS.has(ext) || SCRIPT_EXTENSIONS.has(ext),
      dirs,
    })
    if (cache) cache.fileList = { dirs, files: projectFiles }
  }
  checkDeadline()

  // Track CSS/HTML files and parsed declarations so we read each file once.
  const cssEntries = []
  const htmlEntries = []
  const jsxEntries = []
  const fileData = options.returnFileData ? new Map() : null
  let usesTailwind = Boolean(detected.tailwindConfig)
  const importedPackageCss = new Set()

  // Also load any detected/library CSS outside project walk (e.g. node_modules DS package).
  const walkedPaths = new Set(projectFiles.map((entry) => entry.full))
  for (const extraPath of extraCssPaths) {
    if (walkedPaths.has(extraPath)) continue
    const text = await readTextIfPresent(extraPath, MAX_BUILT_IN_FILE_BYTES)
    if (text === null) continue
    const ext = path.extname(extraPath).toLowerCase()
    const scanned = scanCssText(text, { allowLineComments: ext === ".scss" || ext === ".less" })
    if (TAILWIND_DIRECTIVE.test(text)) usesTailwind = true
    for (const decl of scanned.declarations) {
      if (!decl.isCustomProp) continue
      allDeclaredVars.add(decl.prop)
      rawVarValues.set(decl.prop, decl.value)
    }
    // Harvest settled theme colors from consumed DS package stylesheets too.
    cssEntries.push({ full: extraPath, ext, text, scanned, external: true })
  }

  // Pass 1: stat every file synchronously and concurrently read only uncached/modified files.
  const gate = createLimiter(32)
  const parsedEntries = new Array(projectFiles.length)
  const pendingReads = []
  for (let idx = 0; idx < projectFiles.length; idx += 1) {
    const entry = projectFiles[idx]
    let stat
    try {
      stat = statSync(entry.full)
    } catch {
      parsedEntries[idx] = null
      continue
    }
    if (!stat.isFile() || stat.size > MAX_BUILT_IN_FILE_BYTES) {
      parsedEntries[idx] = null
      continue
    }
    const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`
    const hit = fileCache?.get(entry.full)
    if (hit && hit.stamp === stamp) {
      parsedEntries[idx] = hit
      continue
    }
    const slot = idx
    pendingReads.push(
      gate(async () => {
        let text = null
        try {
          text = await fs.readFile(entry.full, "utf8")
        } catch {
          text = null
        }
        const parsed = parseProjectFileForTokens(entry.full, entry.ext, text, stamp)
        if (fileCache) fileCache.set(entry.full, parsed)
        parsedEntries[slot] = parsed
      })
    )
  }
  if (pendingReads.length) await Promise.all(pendingReads)
  checkDeadline()

  // Prune deleted paths from fileCache so memory stays bounded to the project.
  if (fileCache && fileCache.size > projectFiles.length + 64) {
    for (const key of fileCache.keys()) {
      if (!walkedPaths.has(key)) fileCache.delete(key)
    }
  }

  for (let idx = 0; idx < parsedEntries.length; idx += 1) {
    const parsed = parsedEntries[idx]
    if (!parsed || parsed.kind === "skip") continue
    if (fileData) fileData.set(parsed.full, parsed)
    if (parsed.kind === "css") {
      if (parsed.usesTailwind) usesTailwind = true
      for (const spec of parsed.pkgImportSpecs) {
        const resolvedPkg = resolvePackageImport(projectRoot, spec)
        if (resolvedPkg && STYLESHEET_EXTENSIONS.has(path.extname(resolvedPkg).toLowerCase())) {
          importedPackageCss.add(resolvedPkg)
        }
      }
      for (const name of parsed.declaredVars) allDeclaredVars.add(name)
      for (const [prop, value, preferred] of parsed.rawVarPairs) {
        if (!rawVarValues.has(prop) || preferred) rawVarValues.set(prop, value)
      }
      cssEntries.push(parsed)
    } else if (parsed.kind === "html") {
      if (parsed.usesTailwind) usesTailwind = true
      for (const name of parsed.declaredVars) allDeclaredVars.add(name)
      for (const [prop, value] of parsed.rawVarPairs) rawVarValues.set(prop, value)
      htmlEntries.push(parsed)
    } else {
      for (const name of parsed.declaredVars) allDeclaredVars.add(name)
      if (parsed.kind === "jsx") jsxEntries.push(parsed)
    }
  }

  // Tailwind v4 defines `--spacing`, `--font-*`, `--color-*`, etc. in its own
  // `tailwindcss/theme.css` (sometimes nested under `@tailwindcss/postcss`,
  // `@tailwindcss/vite`, or `@tailwindcss/cli`); include those declared names.
  let tailwindThemeCss = resolvePackageImport(projectRoot, "tailwindcss/theme.css")
  if (!tailwindThemeCss) {
    for (const adapter of ["@tailwindcss/postcss", "@tailwindcss/vite", "@tailwindcss/cli"]) {
      const adapterPath = resolveFromProject(projectRoot, adapter)
      if (!adapterPath) continue
      usesTailwind = true
      try {
        tailwindThemeCss = createRequire(adapterPath).resolve("tailwindcss/theme.css")
        break
      } catch {
        // Adapter installed without a resolvable theme.css; still add Tailwind v4's `--spacing`.
        allDeclaredVars.add("--spacing")
      }
    }
  }
  if (tailwindThemeCss) {
    usesTailwind = true
    importedPackageCss.add(tailwindThemeCss)
  }

  // Read any `@import`ed npm stylesheets (1 level) so their custom properties count as declared.
  for (const pkgCss of importedPackageCss) {
    if (extraCssPaths.has(pkgCss)) continue
    const text = await readTextIfPresent(pkgCss, 2 * 1024 * 1024)
    if (text === null) continue
    for (const match of text.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) {
      allDeclaredVars.add(match[1])
    }
    for (const partial of importedStylesheetFiles(pkgCss, text, path.dirname(pkgCss))) {
      for (const match of partial.text.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) {
        allDeclaredVars.add(match[1])
      }
    }
  }

  // Pass 2: settle color/radius/spacing tokens from global, theme, or palette selector blocks.
  const lookupVar = (name) => rawVarValues.get(name)
  const harvestTokensFromScan = (scanned) => {
    const bySelector = new Map()
    for (const decl of scanned.declarations) {
      if (!decl.isCustomProp) continue
      const key = decl.inTheme ? "@theme" : decl.selector ?? ""
      const list = bySelector.get(key)
      if (list) list.push(decl)
      else bySelector.set(key, [decl])
    }
    for (const [selector, decls] of bySelector) {
      const settledColors = []
      for (const decl of decls) {
        const settled = settleValue(decl.value, lookupVar)
        const parsed = parseCssColor(settled)
        if (parsed && parsed.a > 0) settledColors.push({ decl, settled, parsed })
      }
      const isGlobalPalette =
        selector === "@theme" ||
        THEME_SELECTOR_HINT.test(selector) ||
        settledColors.length >= 4
      if (!isGlobalPalette) continue
      for (const { decl, settled, parsed } of settledColors) {
        addColorToken(decl.prop, settled, parsed)
      }
      for (const decl of decls) {
        if (!/(?:radius|corner|round)/i.test(decl.prop)) continue
        const settled = settleValue(decl.value, lookupVar)
        const px = lengthToPx(settled)
        if (px !== null) {
          const shortName = decl.prop.replace(/^--(?:radius|corner|rounded)-/i, "")
          if (shortName && !radiusTokens.some((t) => t.cssVar === decl.prop)) {
            radiusTokens.push({ name: shortName, px, cssVar: decl.prop })
          }
        }
      }
    }
  }

  for (const entry of cssEntries) harvestTokensFromScan(entry.scanned)
  for (const entry of htmlEntries) {
    for (const { scanned } of entry.blockScans) harvestTokensFromScan(scanned)
  }
  checkDeadline()

  // Per-run memoized token suggester (154x on Tailwind v4) and color matcher (20x).
  const suggestToken = createTokenSuggester(allDeclaredVars)
  const colorMatchMemo = new Map()
  const matchColorCached = (parsed, property) => {
    const roleIdx = propertyRoleIndex(property)
    const key = `${Math.round(parsed.r * 10000)},${Math.round(parsed.g * 10000)},${Math.round(parsed.b * 10000)},${Math.round(parsed.a * 10000)}|${roleIdx}`
    const hit = colorMatchMemo.get(key)
    if (hit !== undefined) return hit
    const result = matchColorToken(parsed, property, colorTokens, rawVarValues)
    colorMatchMemo.set(key, result)
    return result
  }

  const getStarts = (entry) => {
    if (!entry.starts) entry.starts = lineStarts(entry.text)
    return entry.starts
  }

  // Pass 3: audit declarations across CSS, HTML, and JSX/TSX.
  const findings = []
  const pushFinding = (file, starts, startOffset, endOffset, data) => {
    if (findings.length >= MAX_FINDINGS + 100) return
    if (startOffset < 0 || endOffset <= startOffset) return
    const start = positionAt(starts, startOffset)
    const end = positionAt(starts, endOffset)
    findings.push({
      file,
      line: start.line,
      column: start.column,
      endLine: end.line,
      endColumn: end.column,
      ...data,
    })
  }

  const checkVarRefs = (file, starts, value, valueStart, selector, property) => {
    if (!value.includes("var(")) return
    for (const ref of findVarReferencesInCssValue(value, valueStart)) {
      if (allDeclaredVars.has(ref.name) || RUNTIME_VAR_PREFIX.test(ref.name)) continue
      const suggestion = suggestToken(ref.name)
      // An intentional extension hook with a fallback (`var(--custom-override, auto)`)
      // is skipped unless it looks like a clear typo of a real declared token.
      if (ref.hasFallback && !suggestion) continue
      const message = suggestion
        ? `${ref.name} is not declared in this project's token sources. Did you mean ${suggestion}?`
        : `${ref.name} is not declared in this project's token sources.`
      pushFinding(file, starts, ref.start, ref.end, {
        rule: "tokens/no-undeclared-token",
        severity: ref.hasFallback ? "warning" : "error",
        message,
        selector,
        property,
        literal: ref.name,
      })
    }
  }

  const checkCssDeclarations = (file, starts, scanned) => {
    for (const decl of scanned.declarations) {
      if (decl.nonStyle) continue
      checkVarRefs(file, starts, decl.value, decl.valueStart, decl.selector, decl.prop)
      if (decl.isCustomProp) continue
      if (!COLOR_CSS_PROPERTIES.has(decl.prop)) continue
      for (const hit of findRawColorsInCssValue(decl.value, decl.valueStart)) {
        const match = matchColorCached(hit.parsed, decl.prop)
        pushFinding(file, starts, hit.start, hit.end, {
          rule: "tokens/no-raw-colors",
          severity: "error",
          message: formatRawColorMessage(hit.text, match),
          selector: decl.selector,
          property: decl.prop,
          literal: hit.text,
        })
      }
    }
  }

  // Tailwind arbitrary utility scanners (shared by HTML `class="..."` and JSX/TSX strings).
  const TW_COLOR_RE =
    /(?:^|[\s"'`])((?:(?:[a-z0-9-]+:)*!?(?:bg|text|border(?:-[trblxyse])?|outline|ring(?:-offset)?|fill|stroke|caret|accent|decoration|divide|shadow|from|via|to|placeholder))-\[((?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch|oklab|hwb|lch|lab)\([^\]\s"'`]+\)))\])/g
  const TW_VAR_RE =
    /(?:^|[\s"'`])((?:[a-z0-9-]+:)*!?[a-z][a-z0-9-]*-\[[^\]]*var\(\s*(--[A-Za-z0-9_-]+)\s*(,?[^)]*)\)[^\]]*\])/g
  const TW_RADIUS_RE =
    /(?:^|[\s"'`])(((?:[a-z0-9-]+:)*!?rounded(?:-[trblse]{1,2})?-)(\[(\d+(?:\.\d+)?)(px|rem)\]))(?=$|[\s"'`])/g
  const TW_SPACE_RE =
    /(?:^|[\s"'`])(((?:[a-z0-9-]+:)*!?(?:p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap(?:-[xy])?)-)(\[(\d+(?:\.\d+)?)(px)\]))(?=$|[\s"'`])/g

  const twPropForClass = (cls) => {
    const base = cls.replace(/^(?:[a-z0-9-]+:)*!?/, "")
    if (base.startsWith("bg-") || base.startsWith("from-") || base.startsWith("via-") || base.startsWith("to-")) return "background-color"
    if (base.startsWith("text-") || base.startsWith("placeholder-") || base.startsWith("caret-")) return "color"
    if (base.startsWith("border-") || base.startsWith("divide-") || base.startsWith("ring-")) return "border-color"
    if (base.startsWith("outline-")) return "outline-color"
    if (base.startsWith("fill-")) return "fill"
    if (base.startsWith("stroke-")) return "stroke"
    if (base.startsWith("shadow-")) return "box-shadow"
    return "color"
  }

  const classAttrSelector = (token) => `[class~="${token.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`

  const skipTailwindClasses = context.skipTailwindClasses === true

  const scanTailwindString = (file, starts, chunk, chunkOffset) => {
    if (skipTailwindClasses) return
    for (const match of chunk.matchAll(TW_COLOR_RE)) {
      const fullClass = match[1]
      const rawColor = match[2]
      const normalized = rawColor.replace(/_/g, " ")
      const parsed = parseCssColor(normalized)
      if (!parsed || parsed.a <= 0) continue
      const classPos = match.index + match[0].length - fullClass.length
      const colorPos = classPos + fullClass.indexOf("[") + 1
      const property = twPropForClass(fullClass)
      const colorMatch = matchColorCached(parsed, property)
      pushFinding(file, starts, chunkOffset + colorPos, chunkOffset + colorPos + rawColor.length, {
        rule: "tokens/no-raw-colors",
        severity: "error",
        message: formatRawColorMessage(rawColor, colorMatch),
        selector: classAttrSelector(fullClass),
        property,
        literal: rawColor,
      })
    }

    if (chunk.includes("var(")) {
      for (const match of chunk.matchAll(TW_VAR_RE)) {
        const fullClass = match[1]
        const varName = match[2]
        const tail = match[3] ?? ""
        if (allDeclaredVars.has(varName) || RUNTIME_VAR_PREFIX.test(varName)) continue
        const hasFallback = tail.startsWith(",") && tail.slice(1).trim().length > 0
        const suggestion = suggestToken(varName)
        if (hasFallback && !suggestion) continue
        const classPos = match.index + match[0].length - fullClass.length
        const varPos = classPos + fullClass.indexOf(varName)
        pushFinding(file, starts, chunkOffset + varPos, chunkOffset + varPos + varName.length, {
          rule: "tokens/no-undeclared-token",
          severity: hasFallback ? "warning" : "error",
          message: suggestion
            ? `${varName} is not declared in this project's token sources. Did you mean ${suggestion}?`
            : `${varName} is not declared in this project's token sources.`,
          selector: classAttrSelector(fullClass),
          property: twPropForClass(fullClass),
          literal: varName,
        })
      }
    }

    if (!usesTailwind) return

    // Arbitrary border-radius values (`rounded-[14px]`, `rounded-[12px]`).
    if (chunk.includes("rounded")) {
      for (const match of chunk.matchAll(TW_RADIUS_RE)) {
        const fullClass = match[1]
        const prefix = match[2]
        const px = lengthToPx(`${match[4]}${match[5]}`)
        if (px === null || px <= 1 || px >= 999) continue
        const classPos = match.index + match[0].length - fullClass.length
        const namedScale = radiusTokens.filter((t) => !t.cssVar && /^[a-z0-9-]+$/i.test(t.name))
        const exactScale = namedScale.filter((t) => Math.abs(t.px - px) <= 0.5)
        let message
        if (exactScale.length === 1) {
          const replacement = `${prefix}${exactScale[0].name}`
          message = `"${fullClass}" uses an arbitrary radius matching ${replacement} (${exactScale[0].px}px). Use ${replacement}.`
        } else if (radiusTokens.length > 0) {
          const nearest = [...radiusTokens]
            .sort((a, b) => Math.abs(a.px - px) - Math.abs(b.px - px))
            .slice(0, 3)
            .map((t) => (t.cssVar ? t.cssVar : `${prefix}${t.name}`))
          message = `"${fullClass}" uses an arbitrary radius outside the scale. Nearest: ${[...new Set(nearest)].join(", ")}.`
        } else {
          message = `"${fullClass}" uses an arbitrary radius instead of a design-system radius token.`
        }
        pushFinding(file, starts, chunkOffset + classPos, chunkOffset + classPos + fullClass.length, {
          rule: "tokens/no-arbitrary-values",
          severity: "warning",
          message,
          selector: classAttrSelector(fullClass),
          property: "border-radius",
          literal: fullClass,
        })
      }
    }

    // Arbitrary spacing values (`p-[13px]`, `py-[1.5px]`, `gap-[10px]`).
    for (const match of chunk.matchAll(TW_SPACE_RE)) {
      const fullClass = match[1]
      const px = Number.parseFloat(match[4])
      if (!Number.isFinite(px) || px <= 1) continue
      const classPos = match.index + match[0].length - fullClass.length
      const nearest = [...spacingTokens]
        .sort((a, b) => Math.abs(a.px - px) - Math.abs(b.px - px))
        .slice(0, 3)
        .map((t) => t.cssVar ?? t.name)
      const message =
        nearest.length > 0
          ? `"${fullClass}" uses an arbitrary spacing value. Nearest: ${[...new Set(nearest)].join(", ")}.`
          : `"${fullClass}" uses an arbitrary spacing value instead of the spacing scale.`
      pushFinding(file, starts, chunkOffset + classPos, chunkOffset + classPos + fullClass.length, {
        rule: "tokens/no-arbitrary-values",
        severity: "warning",
        message,
        selector: classAttrSelector(fullClass),
        property: "padding",
        literal: fullClass,
      })
    }
  }

  // Audit project CSS files (skip external node_modules DS stylesheets).
  for (const entry of cssEntries) {
    if (entry.external) continue
    checkCssDeclarations(entry.full, getStarts(entry), entry.scanned)
    if (findings.length >= MAX_FINDINGS + 100) break
  }
  checkDeadline()

  // Audit HTML / Vue / Svelte files (`<style>`, inline `style="..."`, Tailwind `class="..."`).
  for (const entry of htmlEntries) {
    const starts = getStarts(entry)
    for (const { scanned } of entry.blockScans) {
      checkCssDeclarations(entry.full, starts, scanned)
    }
    const html = entry.text
    const lower = html.toLowerCase()
    let svgDepth = 0
    let i = 0
    while (i < html.length) {
      if (lower.startsWith("<!--", i)) {
        const end = lower.indexOf("-->", i + 4)
        i = end === -1 ? html.length : end + 3
        continue
      }
      if (lower.startsWith("<script", i) && /[\s>/]/.test(lower[i + 7] ?? "")) {
        const close = lower.indexOf("</script", i + 7)
        if (close === -1) break
        const gt = lower.indexOf(">", close + 8)
        i = gt === -1 ? html.length : gt + 1
        continue
      }
      if (lower.startsWith("<style", i) && /[\s>/]/.test(lower[i + 6] ?? "")) {
        const close = lower.indexOf("</style", i + 6)
        if (close === -1) break
        const gt = lower.indexOf(">", close + 7)
        i = gt === -1 ? html.length : gt + 1
        continue
      }
      if (html[i] === "<") {
        let end = i + 1
        let q = ""
        while (end < html.length) {
          const c = html[end]
          if (q) {
            if (c === q) q = ""
          } else if (c === '"' || c === "'") {
            q = c
          } else if (c === ">") {
            break
          }
          end += 1
        }
        if (end >= html.length) break
        const tagSlice = html.slice(i, end + 1)
        const tagMatch = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(tagSlice)
        if (tagMatch) {
          const isClosing = tagMatch[1] === "/"
          const tagName = tagMatch[2].toLowerCase()
          const selfClosing = tagSlice.endsWith("/>")
          if (tagName === "svg") {
            if (isClosing) svgDepth = Math.max(0, svgDepth - 1)
            else if (!selfClosing) svgDepth += 1
          } else if (!isClosing && svgDepth === 0) {
            const selector = selectorFromTagAttrs(tagSlice)
            for (const styleMatch of tagSlice.matchAll(/\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
              const inner = styleMatch[2] ?? styleMatch[3] ?? ""
              const innerOffset = i + styleMatch.index + styleMatch[0].indexOf(styleMatch[1]) + 1
              const inlineScan = scanCssText(`_ { ${inner} }`, { baseOffset: innerOffset - 4 })
              for (const decl of inlineScan.declarations) {
                checkVarRefs(entry.full, starts, decl.value, decl.valueStart, selector, decl.prop)
                if (decl.isCustomProp || !COLOR_CSS_PROPERTIES.has(decl.prop)) continue
                for (const hit of findRawColorsInCssValue(decl.value, decl.valueStart)) {
                  const match = matchColorCached(hit.parsed, decl.prop)
                  pushFinding(entry.full, starts, hit.start, hit.end, {
                    rule: "tokens/no-raw-colors",
                    severity: "error",
                    message: formatRawColorMessage(hit.text, match),
                    selector,
                    property: decl.prop,
                    literal: hit.text,
                  })
                }
              }
            }
            if (usesTailwind) {
              for (const clsMatch of tagSlice.matchAll(/\bclass\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
                const inner = clsMatch[2] ?? clsMatch[3] ?? ""
                const innerOffset = i + clsMatch.index + clsMatch[0].indexOf(clsMatch[1]) + 1
                scanTailwindString(entry.full, starts, inner, innerOffset)
              }
            }
          }
        }
        i = end + 1
        continue
      }
      i += 1
    }
    if (findings.length >= MAX_FINDINGS + 100) break
  }
  checkDeadline()

  // Audit JSX / TSX files using cached extracted string chunks and `style={{ ... }}` props.
  for (let idx = 0; idx < jsxEntries.length; idx += 1) {
    const entry = jsxEntries[idx]
    const parts = entry.jsxParts
    if (!parts || (parts.twChunks.length === 0 && parts.styleProps.length === 0)) continue
    const starts = getStarts(entry)
    for (let j = 0; j < parts.twChunks.length; j += 1) {
      const item = parts.twChunks[j]
      scanTailwindString(entry.full, starts, item.chunk, item.offset)
    }
    for (let j = 0; j < parts.styleProps.length; j += 1) {
      const item = parts.styleProps[j]
      checkVarRefs(entry.full, starts, item.strVal, item.quoteOffset, item.selector, item.cssProp ?? item.propName)
      if (!item.cssProp) continue
      for (const hit of findRawColorsInCssValue(item.strVal, item.quoteOffset)) {
        const match = matchColorCached(hit.parsed, item.cssProp)
        pushFinding(entry.full, starts, hit.start, hit.end, {
          rule: "tokens/no-raw-colors",
          severity: "error",
          message: formatRawColorMessage(hit.text, match),
          selector: item.selector,
          property: item.cssProp,
          literal: hit.text,
        })
      }
    }
    if (findings.length >= MAX_FINDINGS + 100) break
    if ((idx & 63) === 63) checkDeadline()
  }

  return fileData ? { findings, fileData } : { findings }
}

const CHILD_RUNNERS = {
  tokens: childTokens,
  stylelint: childStylelint,
  "ds-lint": childDsLint,
  shadcn: childShadcn,
}

/* -------------------------------------------------------------------------
 * The ignore store
 * ---------------------------------------------------------------------- */

/**
 * A queue that runs each task after the one before it has settled.
 *
 * The ignore store and the fix route both read a file, decide, and write it
 * back. Two of those interleaved is a lost update: both read the old text and
 * the second write drops the first one's change. Running them one at a time is
 * the whole fix, and a failed task must not wedge the queue behind it.
 */
function createIgnoreStore({ stateDir }) {
  const storeDir = path.resolve(stateDir)
  const ignoreFile = path.join(storeDir, "lint-ignored.json")
  const serial = createSerial()

  async function readFileIds({ backupCorrupt = false } = {}) {
    let raw
    try {
      raw = await fs.readFile(ignoreFile, "utf8")
    } catch {
      return []
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      if (backupCorrupt) await keepUnreadable(ignoreFile)
      return []
    }
    const rows = Array.isArray(parsed?.ids) ? parsed.ids : []
    const ids = []
    const seen = new Set()
    for (const row of rows) {
      if (typeof row !== "string" || !FINDING_ID_PATTERN.test(row) || seen.has(row)) continue
      seen.add(row)
      ids.push(row)
      if (ids.length >= MAX_FINDINGS) break
    }
    return ids
  }

  async function writeFileIds(ids) {
    await writeFileAtomicAsync(ignoreFile, `${JSON.stringify({ ids }, null, 2)}\n`)
  }

  return {
    read() {
      return serial(() => readFileIds())
    },

    add(ids) {
      return serial(async () => {
        const current = await readFileIds({ backupCorrupt: true })
        // At the cap the OLDEST dismissals go, never the one just made. This
        // kept the first 5000 and answered 200 without the new id, so Ignore
        // looked like it worked and the row came back on the next run. An old
        // id is also the likeliest to name a finding that no longer exists.
        const fresh = new Set(ids)
        const merged = [...current.filter((id) => !fresh.has(id)), ...fresh].slice(-MAX_FINDINGS)
        await writeFileIds(merged)
        return merged
      })
    },

    remove(ids) {
      return serial(async () => {
        const dropped = new Set(ids)
        const kept = (await readFileIds({ backupCorrupt: true })).filter((id) => !dropped.has(id))
        await writeFileIds(kept)
        return kept
      })
    },
  }
}

/* -------------------------------------------------------------------------
 * The store
 * ---------------------------------------------------------------------- */

/** Ids a request may name: hashes this module minted, and nothing a client composed. */
function readIds(body) {
  const ids = Array.isArray(body?.ids) ? body.ids : null
  if (!ids) throw badRequest("This needs an array of finding ids")
  if (ids.length > MAX_IDS_PER_REQUEST) {
    throw badRequest(`No more than ${MAX_IDS_PER_REQUEST} findings in one request`)
  }
  const clean = []
  for (const id of ids) {
    if (typeof id !== "string" || !FINDING_ID_PATTERN.test(id)) {
      throw badRequest("A finding id is not one this audit produced")
    }
    clean.push(id)
  }
  return [...new Set(clean)]
}

/**
 * Splices applied back to front, the only order in which earlier offsets stay
 * valid. The caller drops overlapping fixes first; an overlap that reaches
 * here is a bug worth surfacing, so it throws rather than writing a corrupt
 * file.
 */
function applyEdits(source, edits) {
  const ordered = [...edits].sort((a, b) => b.start - a.start)
  let output = source
  let previousStart = Number.POSITIVE_INFINITY
  for (const edit of ordered) {
    if (edit.end > previousStart) throw new Error("overlapping edits to one file")
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end)
    previousStart = edit.start
  }
  return output
}

/** One audit per project. */
export function createDesignLint(config, { libraries = null, watch = false } = {}) {
  const projectRoot = path.resolve(config.projectRoot)
  const ignores = createIgnoreStore({ stateDir: config.stateDir })
  const tokensCache = { fileList: null, files: new Map(), lastTokensRun: null }
  const watcher = watch ? getProjectWatcher(projectRoot) : null
  const watchToken = watcher ? watcher.subscribe() : null
  let toolsCache = null

  /**
   * postcss, resolved from the project and remembered, because an audit parses
   * every stylesheet that has a finding in it and resolving the parser once per
   * file would be the slowest part of a run.
   */
  let cachedPostcss
  async function loadPostcss() {
    if (cachedPostcss !== undefined) return cachedPostcss
    const resolved = resolveFromProject(projectRoot, "postcss")
    if (resolved === null) {
      cachedPostcss = null
      return cachedPostcss
    }
    try {
      const loaded = await import(importUrl(resolved))
      cachedPostcss = loaded.default ?? loaded
    } catch {
      cachedPostcss = null
    }
    return cachedPostcss
  }

  /** Every checker, with whether it will run here and the one sentence saying why. */
  async function describeTools() {
    let libsKey = null
    if (watcher && watcher.alive && watchToken && !watchToken.treeDirty && watchToken.dirtyFiles.size === 0 && toolsCache) {
      const rootStamp = stampDir(projectRoot)
      const pkgStat = (() => {
        try {
          const s = statSync(path.join(projectRoot, "package.json"))
          return `${s.mtimeMs}:${s.size}:${s.ino}`
        } catch {
          return null
        }
      })()
      if (
        rootStamp &&
        toolsCache.rootStamp &&
        rootStamp.mtimeMs === toolsCache.rootStamp.mtimeMs &&
        rootStamp.size === toolsCache.rootStamp.size &&
        rootStamp.ino === toolsCache.rootStamp.ino &&
        pkgStat === toolsCache.pkgStat
      ) {
        const enabledLibs = await readEnabledLibraries(libraries, config?.stateDir)
        libsKey = enabledLibs.map((e) => `${e.name}|${e.source?.path ?? ""}|${catalogTokenCount(e.catalog)}`).join(";")
        if (libsKey === toolsCache.libsKey) {
          return toolsCache.result
        }
      }
    }

    // Every configuration file this asks about sits at the project root, so one
    // listing of it settles which of some twenty spellings are worth a stat, and
    // is the first directory the Tailwind walk needs anyway. Compared without
    // case, since a case-insensitive disk opens `.StylelintRC` by any spelling;
    // a root that cannot be listed is probed name by name, as before.
    //
    // The package lookups are synchronous, so they are placed where disk work
    // is in flight: the listing during the first, which the Tailwind walk
    // waits on, and the reads it unlocks during the rest.
    const rootListing = fs.readdir(projectRoot, { withFileTypes: true }).catch(() => null)
    const shadcnPath = resolveFromProject(projectRoot, "@shadcn/lint")
    const rootEntries = await rootListing
    const present = rootEntries && new Set(rootEntries.map((entry) => entry.name.toLowerCase()))
    const mayExist = (name) => present === null || present.has(name.toLowerCase())

    const reads = Promise.all([
      readStylelintConfig(projectRoot, mayExist),
      readFirstPresent(projectRoot, DS_LINT_CONFIG_FILES, mayExist),
      shadcnPath === null ? { uses: false, evidence: null } : detectTailwind(projectRoot, rootEntries, mayExist),
    ])
    const stylelintPath = resolveFromProject(projectRoot, "stylelint")
    const dsLintPath = resolveFromProject(projectRoot, "ds-lint")
    const eslintPath = shadcnPath === null ? null : resolveFromProject(projectRoot, "eslint")

    const [stylelintConfig, dsLintFound, tailwind] = await reads
    const dsLintConfig = dsLintFound?.file ?? null

    const stylelint = (() => {
      if (stylelintPath === null) {
        return { available: false, reason: "Stylelint is not installed in this project." }
      }
      if (stylelintConfig === null) {
        return { available: false, reason: "This project has no Stylelint configuration." }
      }
      if (!checksDesignSystem(stylelintConfig.text)) {
        return {
          available: false,
          reason: `${stylelintConfig.file} sets up formatting rules, not token rules, so it has nothing to say about the design system.`,
        }
      }
      return { available: true, reason: `Configured in ${stylelintConfig.file}.` }
    })()

    const dsLint = (() => {
      if (dsLintPath === null) {
        return { available: false, reason: "ds-lint is not installed in this project." }
      }
      if (dsLintConfig === null) {
        return { available: false, reason: "This project has no ds-lint configuration." }
      }
      return { available: true, reason: `Configured in ${dsLintConfig}.` }
    })()

    // The verdict this whole function exists for. See the header: on a project
    // whose design system is custom properties rather than utility classes,
    // this checker's token discovery finds nothing and its unknown-class rule
    // reports every class name in the project. Unavailable with a reason is the
    // correct answer, and it is a better one than a thousand wrong findings.
    const shadcn = (() => {
      if (shadcnPath === null) {
        return { available: false, reason: "shadcn/lint is not installed in this project." }
      }
      if (!tailwind.uses) {
        return {
          available: false,
          reason:
            "This project does not use Tailwind. shadcn/lint reads utility classes, so on a design system built from custom properties it finds no tokens and reports ordinary class names as errors.",
        }
      }
      if (eslintPath === null) {
        return { available: false, reason: "shadcn/lint runs as an ESLint plugin, and ESLint is not installed here." }
      }
      return { available: true, reason: `Tailwind found in ${tailwind.evidence}.` }
    })()

    const externalTokenChecker = stylelint.available
      ? "Tokens (Stylelint)"
      : dsLint.available
        ? "ds-lint"
        : null
    const builtInProbe = externalTokenChecker
      ? null
      : await probeBuiltInTokens(projectRoot, { config, librariesStore: libraries, rootEntries })
    const tokensVerdict = externalTokenChecker
      ? {
          available: false,
          reason: `Skipped because ${externalTokenChecker} already checks this project's tokens.`,
        }
      : {
          available: builtInProbe.available,
          reason: builtInProbe.reason,
        }

    const verdicts = { tokens: tokensVerdict, stylelint, "ds-lint": dsLint, shadcn }
    const files = {
      tokens: builtInProbe?.source ?? null,
      stylelint: stylelintConfig?.file ?? null,
      "ds-lint": dsLintConfig,
      shadcn: tailwind.evidence,
    }
    const result = TOOLS.map((tool) => ({
      id: tool.id,
      name: tool.name,
      available: verdicts[tool.id].available,
      reason: verdicts[tool.id].reason,
      configFile: verdicts[tool.id].available ? files[tool.id] : null,
    }))
    if (watcher && watcher.alive && watchToken) {
      const enabledLibs = libsKey === null ? await readEnabledLibraries(libraries, config?.stateDir) : null
      const computedLibsKey =
        libsKey ?? enabledLibs.map((e) => `${e.name}|${e.source?.path ?? ""}|${catalogTokenCount(e.catalog)}`).join(";")
      const pkgStat = (() => {
        try {
          const s = statSync(path.join(projectRoot, "package.json"))
          return `${s.mtimeMs}:${s.size}:${s.ino}`
        } catch {
          return null
        }
      })()
      toolsCache = { rootStamp: stampDir(projectRoot), pkgStat, libsKey: computedLibsKey, result }
      watchToken.treeDirty = false
      watchToken.dirtyFiles.clear()
    }
    return result
  }

  /** Compact token context passed on stdin to the built-in child process. */
  async function builtInContext(skipTailwindClasses) {
    const enabledLibs = await readEnabledLibraries(libraries, config.stateDir)
    return {
      catalog: config.designSystem?.catalog ?? null,
      libraries: enabledLibs.map((entry) => ({
        name: entry.name,
        sourcePath: entry.source?.kind === "css" ? entry.source.path : null,
        catalog: entry.catalog ?? null,
      })),
      skipTailwindClasses,
    }
  }

  /**
   * Raw findings turned into the shape the panel and the canvas both read.
   *
   * Reuses in-memory scanned text/indexes for built-in `tokens` findings (zero
   * disk re-read and zero CSS re-lex) and reads files for external tools
   * concurrently through `createLimiter(32)`.
   */
  async function enrich(raw, inMemoryFiles = null) {
    const postcss = await loadPostcss()
    const byFile = new Map()
    for (const finding of raw) {
      const list = byFile.get(finding.file)
      if (list) list.push(finding)
      else byFile.set(finding.file, [finding])
    }

    const work = []
    for (const [absolute, list] of byFile) {
      const relative = projectRelative(projectRoot, absolute)
      // A finding in a file outside the project (or a symlink escaping it) is a
      // checker reaching outside scope. Nothing here to mark or fix.
      if (relative === null) continue
      const safePath = resolveInsideProject(projectRoot, absolute)
      if (safePath === null) continue
      work.push({ absolute, relative, safePath, list })
    }

    const gate = createLimiter(32)
    const fileContents = await Promise.all(
      work.map((item) => {
        const mem = inMemoryFiles?.get(item.absolute) ?? inMemoryFiles?.get(item.safePath) ?? null
        if (mem && typeof mem.text === "string") {
          return { text: mem.text, mem }
        }
        return gate(async () => ({ text: await readTextIfPresent(item.safePath), mem: null }))
      })
    )

    const enriched = []
    for (let w = 0; w < work.length; w += 1) {
      const { absolute, relative, list } = work[w]
      const { text, mem } = fileContents[w]
      const starts = text === null ? null : mem ? (mem.starts ??= lineStarts(text)) : lineStarts(text)
      const ext = path.extname(absolute).toLowerCase()
      let parsed = null
      if (text !== null) {
        if (postcss !== null && STYLESHEET_EXTENSIONS.has(ext)) {
          parsed = stylesheetIndex(postcss, text, absolute) ?? fallbackStylesheetIndex(text, starts, absolute)
        } else if (mem && mem.kind === "css") {
          if (!mem.fallbackIndex) mem.fallbackIndex = buildFallbackIndexFromScanned(mem.scanned, starts)
          parsed = mem.fallbackIndex
        } else if (mem && mem.kind === "html") {
          if (!mem.fallbackIndex) {
            const rules = []
            const declarations = []
            for (const { scanned } of mem.blockScans) {
              rules.push(...scanned.rules)
              declarations.push(...scanned.declarations)
            }
            mem.fallbackIndex = buildFallbackIndexFromScanned({ rules, declarations }, starts)
          }
          parsed = mem.fallbackIndex
        } else if (!mem) {
          parsed = fallbackStylesheetIndex(text, starts, absolute)
        }
      }

      for (const finding of list) {
        const start = starts === null ? -1 : offsetAt(starts, text, finding.line, finding.column)
        const end = starts === null ? -1 : offsetAt(starts, text, finding.endLine, finding.endColumn)
        const sliced = start >= 0 && end > start ? text.slice(start, end) : ""
        // The tool's own literal is the fallback, not a replacement for the
        // slice: it is the same bytes when both exist, and it is all there is
        // when the file has moved on since the checker read it.
        const snippet = sliced || finding.literal || ""
        const rule = String(finding.rule ?? "")
        const message = cleanMessage(finding.message, rule)
        const replacement = finding.fixable === false ? null : replacementFor(message, snippet)

        enriched.push({
          tool: finding.tool,
          rule,
          severity: normalizeSeverity(finding.severity),
          message,
          file: relative,
          line: finding.line,
          column: finding.column,
          endLine: finding.endLine,
          endColumn: finding.endColumn,
          selector:
            (parsed === null ? null : innermost(parsed.rules, finding.line, finding.column)) ??
            (typeof finding.selector === "string" && finding.selector ? flattenSelector(finding.selector) : null),
          snippet,
          property:
            (parsed === null ? null : innermost(parsed.declarations, finding.line, finding.column)) ??
            (typeof finding.property === "string" && finding.property ? finding.property : null),
          fix: replacement === null ? null : { replacement },
        })
      }
    }

    // Document order, because the occurrence index below counts along it and a
    // reordering would renumber — and therefore re-id — findings that did not
    // change. Short-circuit equal strings so same-file comparisons skip ICU localeCompare.
    enriched.sort(
      (a, b) =>
        (a.file !== b.file ? a.file.localeCompare(b.file) : 0) ||
        a.line - b.line ||
        a.column - b.column ||
        (a.tool !== b.tool ? a.tool.localeCompare(b.tool) : 0) ||
        (a.rule !== b.rule ? a.rule.localeCompare(b.rule) : 0)
    )

    /**
     * An id has to survive a run, because an ignore is stored against it and a
     * user who dismisses a finding expects it to stay dismissed.
     *
     * So the hash is over what the finding IS — which checker, which rule,
     * which file, which selector, which property, which exact text — and
     * deliberately NOT over the line number. Line numbers move every time
     * anything above them is edited, and an id keyed on one would resurrect
     * every dismissal below the first line anybody touched.
     *
     * The same literal can appear twice inside one block, which is one finding
     * shape and two findings. The occurrence index, counted in document order,
     * is what separates them; it shifts only when a matching finding above is
     * added or removed, which is the smallest set of ids it is possible to
     * disturb without putting the line number back in.
     */
    const occurrences = new Map()
    for (const finding of enriched) {
      const shape = [
        finding.tool,
        finding.rule,
        finding.file,
        finding.selector ?? "",
        finding.property ?? "",
        finding.snippet,
      ].join("|")
      const occurrence = occurrences.get(shape) ?? 0
      occurrences.set(shape, occurrence + 1)
      finding.id = createHash("sha1").update(`${shape}|${occurrence}`).digest("hex").slice(0, 16)
    }

    return enriched
  }

  /**
   * One audit.
   *
   * Every requested checker runs, and one that fails contributes an entry in
   * `errors` rather than taking the run with it. A checker crashing is a normal
   * Tuesday — a config referencing a plugin somebody uninstalled, a stylesheet
   * in a dialect its parser does not speak — and losing the other checkers'
   * findings to it would make the audit as fragile as its flakiest dependency.
   */
  /** finding id -> the checker that reported it; see `audit` and `fix`. */
  const toolOfFinding = new Map()
  /** Every write to source goes through here, one at a time. See `fix`. */
  const writes = createSerial()
  /** Monotonic epoch bumped whenever `fixNow` writes, fencing stale `audit` completions. */
  let writeEpoch = 0
  /** Audit runs in flight, by requested checker set. See `run`. */
  const runsInFlight = new Map()

  async function audit(requested) {
    const startEpoch = writeEpoch
    const tools = await describeTools()
    const wanted =
      requested === null ? tools.filter((tool) => tool.available) : tools.filter((tool) => requested.includes(tool.id))

    const errors = []
    const runnable = []
    for (const tool of wanted) {
      if (tool.available) {
        runnable.push(tool)
        continue
      }
      // An explicit `{ tools: ["tokens"] }` request still runs when the project
      // has tokens even if an external checker caused default routing to skip it.
      if (requested !== null && tool.id === "tokens") {
        const probe = await probeBuiltInTokens(projectRoot, { config, librariesStore: libraries })
        if (probe.available) {
          runnable.push({ ...tool, available: true })
          continue
        }
        errors.push({ tool: tool.id, reason: probe.reason })
        continue
      }
      errors.push({ tool: tool.id, reason: tool.reason })
    }

    const runsShadcn = runnable.some((tool) => tool.id === "shadcn")
    const onlyTokens = runnable.length === 1 && runnable[0].id === "tokens"
    const tokensPayload = runnable.some((tool) => tool.id === "tokens")
      ? await builtInContext(runsShadcn)
      : null

    const statStampOf = (file) => {
      try {
        const s = statSync(file)
        return `${s.mtimeMs}:${s.size}:${s.ino}`
      } catch {
        return null
      }
    }

    // Fast path for warm built-in `tokens` runs: when the directory tree, every
    // project file's `mtimeMs:size:ino`, DESIGN.md, package.json, context, and
    // writeEpoch are all unchanged, reuse the enriched findings directly (~3ms vs 250ms).
    let tokensContextKey = null
    if (onlyTokens && tokensPayload) {
      tokensContextKey = JSON.stringify({
        skip: tokensPayload.skipTailwindClasses,
        catalogCount: catalogTokenCount(tokensPayload.catalog),
        libs: tokensPayload.libraries.map((l) => [l.name, l.sourcePath, catalogTokenCount(l.catalog)]),
      })
      const cachedRun = tokensCache.lastTokensRun
      if (
        cachedRun &&
        cachedRun.writeEpoch === startEpoch &&
        cachedRun.contextKey === tokensContextKey &&
        cachedRun.designMdStamp === statStampOf(path.join(projectRoot, "DESIGN.md")) &&
        cachedRun.pkgStamp === statStampOf(path.join(projectRoot, "package.json")) &&
        tokensCache.fileList &&
        dirsFresh(tokensCache.fileList.dirs)
      ) {
        let allUnchanged = true
        const list = tokensCache.fileList.files
        for (let i = 0; i < list.length; i += 1) {
          const full = list[i].full
          const prev = tokensCache.files.get(full)
          if (!prev || statStampOf(full) !== prev.stamp) {
            allUnchanged = false
            break
          }
        }
        if (allUnchanged) {
          if (startEpoch === writeEpoch) {
            for (const [id, tool] of toolOfFinding) if (tool === "tokens") toolOfFinding.delete(id)
            for (const finding of cachedRun.enriched) toolOfFinding.set(finding.id, finding.tool)
          }
          const ignoredIds = new Set(await ignores.read())
          const findingsOut = cachedRun.enriched.slice(0, MAX_FINDINGS).map((f) => ({ ...f, ignored: ignoredIds.has(f.id) }))
          return {
            findings: findingsOut,
            truncated: cachedRun.enriched.length > MAX_FINDINGS,
            ranAt: Date.now(),
            tools: ["tokens"],
            errors,
          }
        }
      }
    }

    const results = await Promise.all(
      runnable.map((tool) => {
        // Built-in `tokens` is pure Dezzi JS with no untrusted project code, so
        // it runs in-process with per-file mtime+size caching. External project
        // linters stay isolated in child processes.
        if (tool.id === "tokens") {
          return childTokens(projectRoot, tokensPayload, {
            cache: tokensCache,
            deadlineAt: Date.now() + TOOL_DEADLINE_MS,
            returnFileData: true,
          }).catch((error) => ({ error: error?.message ?? "tokens failed" }))
        }
        return runToolInChild(tool.id, projectRoot, null)
      })
    )

    const raw = []
    const succeeded = new Set()
    let inMemoryFiles = null
    runnable.forEach((tool, index) => {
      const result = results[index]
      if (result?.error) {
        errors.push({ tool: tool.id, reason: String(result.error).slice(0, 400) })
        return
      }
      succeeded.add(tool.id)
      if (tool.id === "tokens" && result?.fileData instanceof Map) {
        inMemoryFiles = result.fileData
      }
      for (const finding of result?.findings ?? []) raw.push({ ...finding, tool: tool.id })
    })

    const enriched = await enrich(raw, inMemoryFiles)
    if (onlyTokens && succeeded.has("tokens") && startEpoch === writeEpoch && tokensContextKey !== null) {
      tokensCache.lastTokensRun = {
        writeEpoch: startEpoch,
        contextKey: tokensContextKey,
        designMdStamp: statStampOf(path.join(projectRoot, "DESIGN.md")),
        pkgStamp: statStampOf(path.join(projectRoot, "package.json")),
        enriched,
      }
    } else if (succeeded.has("tokens")) {
      tokensCache.lastTokensRun = null
    }
    // Only update toolOfFinding if no fix wrote while this audit was in flight,
    // and only replace entries for checkers that actually succeeded.
    if (startEpoch === writeEpoch) {
      for (const [id, tool] of toolOfFinding) if (succeeded.has(tool)) toolOfFinding.delete(id)
      for (const finding of enriched) toolOfFinding.set(finding.id, finding.tool)
    }
    const ignoredIds = new Set(await ignores.read())
    // Ignored findings are RETURNED, flagged, never filtered. A finding the
    // server drops is one the panel cannot offer to un-ignore, which would make
    // a dismissal permanent and undoable only by hand-editing a JSON file.
    for (const finding of enriched) finding.ignored = ignoredIds.has(finding.id)

    return {
      findings: enriched.slice(0, MAX_FINDINGS),
      truncated: enriched.length > MAX_FINDINGS,
      ranAt: Date.now(),
      tools: runnable.map((tool) => tool.id),
      errors,
    }
  }

  return {
    async tools() {
      return { tools: await describeTools() }
    },

    async run(body = {}) {
      let requested = null
      if (body && body.tools !== undefined && body.tools !== null) {
        if (!Array.isArray(body.tools)) throw badRequest("Run needs an array of tool ids")
        for (const id of body.tools) {
          if (!TOOL_IDS.includes(id)) throw badRequest(`"${id}" is not a checker this editor knows`)
        }
        requested = [...new Set(body.tools)]
      }
      // Two Audit presses (or two panels) while one run is going share it:
      // each run spawns a child per checker, and a second set reading the same
      // files answers nothing the first will not. A fix never shares a run,
      // because it needs positions read after the previous fix wrote.
      const key = requested === null ? "*" : [...requested].sort().join(",")
      const running = runsInFlight.get(key)
      if (running) return running
      const started = audit(requested).finally(() => runsInFlight.delete(key))
      runsInFlight.set(key, started)
      return started
    },

    /**
     * Apply the named findings, as text splices and nothing cleverer.
     *
     * It re-runs the audit first, because the ids came from a run that may be
     * minutes old and the user has been editing since — so the positions this
     * writes against are the ones in the file right now, not the ones in the
     * list on their screen. Only the checkers that reported the requested ids
     * are re-run: each one is a child process that can take seconds, and an id
     * is a hash over its own checker's findings, so the others cannot change
     * it. An id this process has never seen re-runs everything.
     *
     * Then every splice is checked before it is made: the bytes at the recorded
     * range must still BE the snippet the finding covers. A range that no
     * longer holds what the checker saw means the file moved under us, and
     * writing anyway would cut a replacement into the middle of whatever is
     * there now. That is reported as a failure with a reason, which is a row
     * the user can re-audit and fix; a corrupted stylesheet is not.
     *
     * Every fix runs through one queue, re-audit included. Two fixes in one
     * file that overlapped both read the old text, and the second write put
     * back what the first had replaced while both answered "fixed". Queued, the
     * second one audits the file the first one wrote, so an id lands in
     * `fixed` only when its edit is in the file.
     */
    async fix(body = {}) {
      const ids = readIds(body)
      return writes(() => fixNow(ids))
    },

    async ignore(body = {}) {
      return { ignored: await ignores.add(readIds(body)) }
    },

    async unignore(body = {}) {
      return { ignored: await ignores.remove(readIds(body)) }
    },

    async ignored() {
      return { ignored: await ignores.read() }
    },
  }

  /** One fix, alone in the write queue. See `fix`. */
  async function fixNow(ids) {
    const owners = new Set(ids.map((id) => toolOfFinding.get(id)))
    const { findings } = await audit(owners.has(undefined) ? null : [...owners])
    const known = new Map(findings.map((finding) => [finding.id, finding]))

    const fixed = []
    const failed = []
    const byFile = new Map()

    for (const id of ids) {
      const finding = known.get(id)
      if (!finding) {
        failed.push({ id, reason: "This finding is no longer reported. Run Audit again." })
        continue
      }
      if (!finding.fix) {
        failed.push({ id, reason: "This finding names no single replacement, so it cannot be applied for you." })
        continue
      }
      const list = byFile.get(finding.file)
      if (list) list.push(finding)
      else byFile.set(finding.file, [finding])
    }

    for (const [relative, list] of byFile) {
      const candidate = path.join(projectRoot, relative)
      const absolute = resolveInsideProject(projectRoot, candidate)
      if (absolute === null) {
        for (const finding of list) {
          failed.push({ id: finding.id, reason: `${relative} points outside the project, so it was not written.` })
        }
        continue
      }
      const text = await readTextIfPresent(absolute)
      if (text === null) {
        for (const finding of list) {
          failed.push({ id: finding.id, reason: `${relative} could not be read.` })
        }
        continue
      }

      const starts = lineStarts(text)
      const edits = []
      const applied = []
      for (const finding of list) {
        const start = offsetAt(starts, text, finding.line, finding.column)
        const end = offsetAt(starts, text, finding.endLine, finding.endColumn)
        if (start < 0 || end <= start || text.slice(start, end) !== finding.snippet) {
          failed.push({
            id: finding.id,
            reason: `${relative} changed since it was checked, so this was not written.`,
          })
          continue
        }
        edits.push({ start, end, text: finding.fix.replacement, id: finding.id })
      }

      // Two findings covering the same bytes cannot both be written, and
      // `applyEdits` refuses the whole file over it. Resolving it here means
      // the first one lands and the second is reported, rather than an
      // overlap costing every other fix in the file.
      edits.sort((a, b) => a.start - b.start || a.end - b.end)
      const clear = []
      let previousEnd = -1
      for (const edit of edits) {
        if (edit.start < previousEnd) {
          failed.push({
            id: edit.id,
            reason: "This overlaps another fix in the same place. Apply them one at a time.",
          })
          continue
        }
        previousEnd = edit.end
        clear.push(edit)
        applied.push(edit.id)
      }
      if (clear.length === 0) continue

      try {
        writeEpoch += 1
        await writeFileAtomicAsync(absolute, applyEdits(text, clear))
        tokensCache.files.delete(absolute)
        tokensCache.lastTokensRun = null
        toolsCache = null
        fixed.push(...applied)
      } catch (error) {
        for (const id of applied) {
          failed.push({ id, reason: `${relative} could not be written: ${error?.message ?? "unknown error"}` })
        }
      }
    }

    return { fixed, failed }
  }
}

/* -------------------------------------------------------------------------
 * Child mode
 * ---------------------------------------------------------------------- */

/**
 * This same file, run as a program, is the child a checker executes in.
 *
 * One file rather than two because the two halves are one contract — the shape
 * the child prints is the shape the parent reads — and a second file is where
 * that contract goes to drift. The guard is an exact path comparison, so
 * importing this module never runs it.
 */
async function readChildStdin() {
  if (process.stdin.isTTY) return {}
  let text = ""
  process.stdin.setEncoding("utf8")
  for await (const chunk of process.stdin) {
    if (text.length < 8 * 1024 * 1024) text += chunk
  }
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

async function runAsChild(toolId, projectRoot) {
  let payload
  try {
    const runner = CHILD_RUNNERS[toolId]
    if (!runner) throw new Error(`${toolId} is not a checker this editor knows`)
    const root = path.resolve(projectRoot)
    const context = toolId === "tokens" ? await readChildStdin() : undefined

    /**
     * The working directory is part of a checker's configuration, whatever its
     * API says, and getting it wrong is silent.
     *
     * Measured: a token plugin resolves the relative paths in its own
     * `tokenSources` against `process.cwd()` when the linter does not hand it
     * one, so running the same project from somewhere else finds no token file,
     * concludes that every token in the project is undeclared, and reports 2,168
     * errors instead of 19. Nothing in that run looks like a misconfiguration —
     * it looks like a project in terrible shape, which is the worst way for an
     * audit to be wrong.
     *
     * A checker's own `cwd` option is passed as well wherever it takes one. This
     * is the backstop for the ones that quietly do not use it, and it is safe to
     * set here precisely because this is a child: the editor's own process never
     * moves, and a chdir in it would break every relative path the server holds.
     */
    process.chdir(root)
    payload = await runner(root, context)
  } catch (error) {
    payload = { error: error?.message ?? `${toolId} failed` }
  }
  // Exit 0 whatever happened: the payload IS the report, and a non-zero exit
  // would have the parent discard a perfectly readable explanation in favour of
  // guessing from a number.
  process.stdout.write(`\n${CHILD_SENTINEL}${JSON.stringify(payload)}`)
}

if (
  process.argv[2] === CHILD_FLAG &&
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runAsChild(process.argv[3] ?? "", process.argv[4] ?? process.cwd())
}
