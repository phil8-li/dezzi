/**
 * An open app's design rules, as one MCP resource an agent reads before it
 * writes a value: the project's own `DESIGN.md` when it has one, and a short
 * list of the tokens DesignLayer detected when it does not.
 *
 * The resource is named by the app's key (`designlayer://apps/<key>/design-system`,
 * with the key the `apps` tool lists, URL-encoded), never by a path to read. A
 * client cannot ask for a file: the key is only compared with the keys of the
 * running editors, the matching editor's registry entry names its project
 * folder, and the files read under that folder are `DESIGN.md` at its top and,
 * without one, the stylesheets an app keeps its tokens in.
 *
 * Every read goes through `readInside`: the path is resolved (links and the
 * case on disk), checked to be inside the project's own real folder, opened
 * once without following a link and without blocking, checked through that one
 * handle to be the same plain file, and only then read, up to a cap. So a
 * `DESIGN.md` or a stylesheet that links outside the project is never read,
 * not even to be thrown away, and a FIFO cannot hang the MCP server. This is
 * also why token detection here does not reuse `detectHostDesignSystem`: that
 * reads by lexical path and checks after. Nothing here throws; an unreadable
 * project reads as one with no design file and no tokens.
 *
 * The text served is the project's own, written by whoever owns the project.
 * The skill and the resource's description tell the agent it is data, and the
 * summary strips what could break out of its Markdown code spans.
 */

import fs from "node:fs"
import path from "node:path"

import { TAILWIND_CONFIG_FILES } from "./design-system-detect.mjs"
import { realRoot } from "../runtime/state-dir.mjs"

export const DESIGN_SYSTEM_MIME_TYPE = "text/markdown"
/** The one file name read, at the project's top, spelled exactly so. */
export const DESIGN_FILE = "DESIGN.md"
/** Past this a design file is cut at a line: an agent reads it on every change. */
export const MAX_DESIGN_FILE_BYTES = 256 * 1024
/** How much of one token stylesheet is read for the summary. */
const MAX_STYLESHEET_BYTES = 512 * 1024
/** How many tokens the summary names; the rest are counted. */
export const MAX_SUMMARY_TOKENS = 80
const MAX_TOKEN_VALUE = 80
const MAX_URI = 4096

/*
 * Where an app keeps its entry stylesheet, as `design-system-detect.mjs` looks
 * for it (its own lists are private to it). Folders are listed, never descended.
 */
const STYLESHEET_ENTRIES = [
  "app/globals.css",
  "src/app/globals.css",
  "app/global.css",
  "src/index.css",
  "src/styles/globals.css",
  "styles/globals.css",
  "src/global.css",
  "src/app.css",
  "src/styles.css",
  "src/styles.scss",
]
const STYLE_FOLDERS = ["src/styles", "styles", "src/css", "app/styles"]
const STYLE_EXTENSIONS = new Set([".css", ".scss"])
const MAX_FOLDER_ENTRIES = 40
const MAX_ENTRIES_READ = 24
const MAX_IMPORTS = 12
const IMPORT_RULE = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"';()]+))/g

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)

const PREFIX = "designlayer://apps/"
const SUFFIX = "/design-system"

/** The key `apps` lists for a running app: its real folder and its port. */
export function designSystemAppKey(editor) {
  if (!editor?.projectRoot || !Number.isInteger(editor.appPort)) return null
  return `${realRoot(editor.projectRoot)}|${editor.appPort}`
}

export function designSystemUri(key) {
  return `${PREFIX}${encodeURIComponent(key)}${SUFFIX}`
}

/**
 * The app key a design-system URI names, or null for any other string. Taken
 * encoded (as listed) or as typed; it is only ever compared, never opened.
 */
export function designSystemKey(uri) {
  if (typeof uri !== "string" || uri.length > MAX_URI || !uri.startsWith(PREFIX) || !uri.endsWith(SUFFIX)) return null
  const middle = uri.slice(PREFIX.length, -SUFFIX.length)
  if (!middle) return null
  let key
  try {
    key = decodeURIComponent(middle)
  } catch {
    return null
  }
  return /[\u0000-\u001f\u007f]/.test(key) ? null : key
}

function isInside(root, real) {
  const relative = path.relative(root, real)
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}

/*
 * Inside the project is not enough: `.env.local`, `.git/config` and
 * `node_modules` sit inside it too, and a `DESIGN.md` or a `components.json`
 * entry linking to one would hand its bytes to the agent. Checked on the
 * resolved path and the lexical one, by segment, in any case. What may be read
 * is also bounded by kind: a design file is Markdown, a token file a
 * stylesheet, components.json itself JSON.
 */
const DENIED_SEGMENT = (segment) => {
  const lower = segment.toLowerCase()
  return lower.startsWith(".env") || lower === "node_modules" || lower === ".git" || /^git~\d+$/.test(lower)
}
const KINDS = {
  design: new Set([".md", ".markdown"]),
  style: new Set([".css", ".scss"]),
  json: new Set([".json"]),
  config: new Set([".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"]),
}

function denied(root, file, kind) {
  const relative = path.relative(root, file)
  if (relative.split(path.sep).some(DENIED_SEGMENT)) return true
  return !KINDS[kind]?.has(path.extname(file).toLowerCase())
}

/**
 * At most `cap` bytes of a plain file inside `root`, as `{ text, more, real }`,
 * or null. `root` is already a native real path; `kind` is a key of KINDS.
 */
function readInside(root, absolute, cap, kind) {
  if (denied(root, path.resolve(absolute), kind)) return null
  let real
  try {
    real = fs.realpathSync.native(absolute)
  } catch {
    return null
  }
  if (!isInside(root, real) || denied(root, real, kind)) return null
  let fd = null
  try {
    fd = fs.openSync(real, OPEN_FLAGS)
    const opened = fs.fstatSync(fd)
    if (!opened.isFile()) return null
    // A folder on the way could have been swapped for a link since the check:
    // the name must still resolve inside, to the very file this handle holds.
    const again = fs.realpathSync.native(real)
    const named = fs.statSync(again)
    if (!isInside(root, again) || denied(root, again, kind) || named.dev !== opened.dev || named.ino !== opened.ino) return null
    const buffer = Buffer.alloc(Math.min(cap, opened.size) + 1)
    let length = 0
    while (length < buffer.length) {
      const got = fs.readSync(fd, buffer, length, buffer.length - length, length)
      if (got === 0) break
      length += got
    }
    return { text: buffer.subarray(0, Math.min(length, cap)).toString("utf8"), more: length > cap, real }
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

/** True when `relative` names a plain file inside `root` (opened as a read would, not read). */
function fileInside(root, relative) {
  return readInside(root, path.join(root, relative), 0, "config") !== null
}

/** Text that stays inside one Markdown code span and on one line. */
const clean = (value) => String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/`/g, "'").trim()

/*
 * CSS without its comments. A scan, not `/\/\*[\s\S]*?\*\//g`: that one
 * restarts at every `/*` of an unclosed comment and reads to the end each
 * time, which is quadratic in a 512 KB stylesheet. An unclosed comment runs to
 * the end, as it does in a browser.
 */
function withoutComments(css) {
  let out = ""
  let at = 0
  for (;;) {
    const open = css.indexOf("/*", at)
    if (open < 0) return out + css.slice(at)
    out += css.slice(at, open)
    const close = css.indexOf("*/", open + 2)
    if (close < 0) return out
    at = close + 2
  }
}

/*
 * Every `--name: value` declaration, in order. The text is cut once at `;`,
 * `{` and `}`, and each piece ended by `;` or `}` is matched by an anchored
 * pattern whose parts cannot match the same character: one pass over a
 * stylesheet of any shape. The pattern it replaced (`\s*:\s*([^;{}]+?)\s*`)
 * backtracked cubically on a long unclosed declaration, and that ran inside
 * an MCP read on the server's one thread. A piece still open at the end is
 * not a declaration.
 */
const DECLARATION = /^\s*(--[A-Za-z0-9_-]{1,80})\s*:([^]*)$/
function customProperties(css) {
  const found = []
  const text = withoutComments(css)
  let start = 0
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]
    if (char !== ";" && char !== "{" && char !== "}") continue
    const match = char === "{" ? null : DECLARATION.exec(text.slice(start, at))
    start = at + 1
    if (!match) continue
    const value = clean(match[2].replace(/\s+/g, " "))
    if (value) found.push([match[1], value.length > MAX_TOKEN_VALUE ? `${value.slice(0, MAX_TOKEN_VALUE - 1)}…` : value])
  }
  return found
}

/** Every entry stylesheet to try, in order, as absolute lexical paths. */
function entryCandidates(root) {
  const entries = []
  const add = (relative) => {
    const absolute = path.resolve(root, relative)
    if (isInside(root, absolute) && !entries.includes(absolute)) entries.push(absolute)
  }
  const components = readInside(root, path.join(root, "components.json"), 64 * 1024, "json")
  if (components) {
    try {
      const declared = JSON.parse(components.text)?.tailwind?.css
      if (typeof declared === "string" && declared.trim() && !path.isAbsolute(declared)) add(declared.trim())
    } catch {
      // Not JSON: no declared entry.
    }
  }
  for (const relative of STYLESHEET_ENTRIES) add(relative)
  for (const folder of STYLE_FOLDERS) {
    let names
    try {
      names = fs.readdirSync(path.join(root, folder))
    } catch {
      continue
    }
    for (const name of names.sort().filter((entry) => STYLE_EXTENSIONS.has(path.extname(entry).toLowerCase())).slice(0, MAX_FOLDER_ENTRIES)) {
      add(`${folder}/${name}`)
    }
  }
  return entries
}

/**
 * The tokens of the first entry stylesheet (with its relative imports) that
 * declares any, last declaration winning as in the cascade, and the files
 * that gave at least one.
 */
function stylesheetTokens(root) {
  let tried = 0
  for (const entry of entryCandidates(root)) {
    if (tried >= MAX_ENTRIES_READ) break
    const read = readInside(root, entry, MAX_STYLESHEET_BYTES, "style")
    if (!read) continue
    tried += 1
    const parts = []
    const seen = new Set([read.real])
    for (const match of read.text.matchAll(IMPORT_RULE)) {
      if (parts.length >= MAX_IMPORTS) break
      const specifier = (match[1] ?? match[2] ?? match[3] ?? "").trim()
      if (!specifier || /^[a-z][a-z0-9+.-]*:/i.test(specifier) || specifier.startsWith("//")) continue
      if (!STYLE_EXTENSIONS.has(path.extname(specifier).toLowerCase())) continue
      const imported = readInside(root, path.resolve(path.dirname(read.real), specifier), MAX_STYLESHEET_BYTES, "style")
      if (!imported || seen.has(imported.real)) continue
      seen.add(imported.real)
      parts.push(imported)
    }
    parts.push(read)
    const tokens = new Map()
    const from = []
    for (const part of parts) {
      const found = customProperties(part.text)
      if (!found.length) continue
      from.push(path.relative(root, part.real))
      for (const [name, value] of found) tokens.set(name, value)
    }
    if (tokens.size) return { tokens, from, theme: parts.some((part) => /(^|[^\w-])@theme\b/.test(part.text)) }
  }
  return { tokens: new Map(), from: [], theme: false }
}

function tokenSummary(app, root, designFile) {
  const { tokens, from, theme } = stylesheetTokens(root)
  // Tailwind v4's `@theme` is the scale itself; a v3 config beside it is a leftover.
  const tailwind = theme ? null : TAILWIND_CONFIG_FILES.find((name) => fileInside(root, name)) ?? null
  const lines = [`# Design system: ${clean(app)}`, ""]
  const opening =
    designFile === "refused"
      ? `The project's ${DESIGN_FILE} is not shown: it links outside the project, is not a plain file, or cannot be read.`
      : `There is no ${DESIGN_FILE} at the top of the project.`
  if (tokens.size === 0 && !tailwind) {
    lines.push(`${opening} DesignLayer detected no design tokens. Use the values the project's own styles already use.`)
    return lines.join("\n")
  }
  if (tokens.size === 0) {
    lines.push(`${opening} DesignLayer found no CSS custom properties. The project's scale is in \`${clean(tailwind)}\`: read it before you write a color, size or spacing value.`)
    return lines.join("\n")
  }
  lines.push(`${opening} These are the design tokens DesignLayer detected. Use them in place of raw values.`)
  lines.push("", `Detected from: ${from.map((file) => `\`${clean(file)}\``).join(", ")}`)
  if (tailwind) lines.push("", `Tailwind's theme is in \`${clean(tailwind)}\`.`)
  lines.push("")
  for (const [name, value] of [...tokens].slice(0, MAX_SUMMARY_TOKENS)) lines.push(`- \`${name}\`: \`${value}\``)
  if (tokens.size > MAX_SUMMARY_TOKENS) lines.push("", `${tokens.size - MAX_SUMMARY_TOKENS} more tokens are in the files above.`)
  return lines.join("\n")
}

/**
 * The markdown for one app: `{ text, source }`, where `source` is `design-file`
 * or `tokens`. `projectRoot` comes from the editor registry, never a client.
 */
export function readDesignSystem({ app, projectRoot }) {
  let root
  try {
    root = fs.realpathSync.native(projectRoot)
  } catch {
    return { text: `# Design system: ${clean(app)}\n\nDesignLayer cannot read the project folder, so it has no design rules to show.`, source: "tokens" }
  }
  // On a volume that ignores case, `design.md` would open as DESIGN.md: only
  // the exact name counts, as it would on Linux.
  let named = false
  try {
    named = fs.readdirSync(root).includes(DESIGN_FILE)
  } catch {
    named = false
  }
  const read = named ? readInside(root, path.join(root, DESIGN_FILE), MAX_DESIGN_FILE_BYTES, "design") : null
  if (read) {
    if (!read.more) return { text: read.text, source: "design-file" }
    const cut = read.text.lastIndexOf("\n")
    const kept = cut > 0 ? read.text.slice(0, cut) : read.text
    return {
      text: `${kept}\n\n(${DESIGN_FILE} is longer than ${MAX_DESIGN_FILE_BYTES / 1024} KB. The rest is not shown: read the file in the project for it.)`,
      source: "design-file",
    }
  }
  return { text: tokenSummary(app, root, named ? "refused" : "absent"), source: "tokens" }
}
