/**
 * JavaScript comments, stripped from what `build.mjs` writes to `dist/`.
 *
 * The same decision `tools/strip-css-comments.mjs` made for the stylesheets,
 * carried to the code around them. `dist/` is built unminified so that it stays
 * readable — names, indentation, one statement per line — and esbuild, asked
 * for a readable bundle, also keeps every comment that sits inside an
 * expression, an argument list or an object literal. This codebase writes its
 * prose exactly there, so about a tenth of the editor script every proxied
 * page loads was comment text that no browser runs. The prose stays in
 * `src/`, where the code it explains is; the bundle ships the code.
 *
 * Comments are found by `@babel/parser`'s tokenizer, never by a pattern: the
 * bundle holds `/*` and `//` inside strings, template literals and regex
 * literals. A comment is replaced so that no two tokens join and no line break
 * that separated two tokens disappears, because automatic semicolon insertion
 * reads those (`return` followed by a line break returns nothing):
 *
 *   - alone on its line or lines: removed together with the line;
 *   - tokens on both sides: one line break if the comment held one, else one space;
 *   - code on one side only: removed with the spaces beside it, so the line
 *     break before or after it stays the one that separates the tokens.
 *
 * Every strip is proved before it is returned: the output is tokenized again
 * and must give the same tokens as the input, each with the same type, the same
 * text and the same "a line break comes before me" flag, and exactly the kept
 * comments, same text, same order. Any
 * difference — or output that does not parse — throws with the first
 * difference, so a wrong strip stops the build instead of reaching `dist/`.
 *
 * Nothing in the bundle needs a comment at run time: no `sourceURL` or
 * `sourceMappingURL` (`sourcemap: false`), no legal comments
 * (`legalComments: "none"`), and nothing reads the editor's own code back with
 * `Function.prototype.toString` (React DevTools' dead-code probe does, and
 * `build.mjs` removes that probe). Two kinds stay all the same (`isKept`):
 * esbuild's `// src/…` and `// node_modules/…` lines, which say where each
 * module starts and keep `dist/` navigable, and the `/* @__PURE__ *\/` and
 * `/* @__NO_SIDE_EFFECTS__ *\/` marks, so a tool that bundles or minifies
 * `dist/` again still knows what it may drop. They cost under 2KB of gzip.
 */

import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)

/** The parser file, for `BUILD_FILES` in `build.mjs`: a new parser can cut differently. */
export const PARSER_FILE = require.resolve("@babel/parser")

const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/
const isBreak = (c) => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029"
const isSpace = (c) => c !== undefined && /[\t\v\f \u00a0\ufeff\p{Zs}]/u.test(c)

const fail = (file, message) => {
  throw new Error(`strip-js-comments: ${file}: ${message}`)
}

// Both spellings: esbuild keeps `// @__NO_SIDE_EFFECTS__` on its own line
// above a function declaration (Motion has three).
const ANNOTATION = /^(\/\*\s*[@#]__(PURE|NO_SIDE_EFFECTS)__\s*\*\/|\/\/\s*[@#]__(PURE|NO_SIDE_EFFECTS)__\s*)$/
const MODULE_MARKER = /^\/\/ (src|node_modules)\//

/** A comment the strip leaves in place: an esbuild annotation, or a module marker alone on its line. */
export function isKept(source, { start, end }) {
  const text = source.slice(start, end)
  if (ANNOTATION.test(text)) return true
  if (!MODULE_MARKER.test(text)) return false
  let i = start
  while (i > 0 && isSpace(source[i - 1])) i -= 1
  return i === 0 || isBreak(source[i - 1])
}

/**
 * The tokens of `source` without its comments — each with its parser type, its
 * exact text, and whether a line break (including one inside a removed
 * comment) comes before it — plus the comments themselves.
 */
export function tokenize(source, sourceType, file = "<source>") {
  const { parse } = require("@babel/parser")
  let ast
  try {
    ast = parse(source, { sourceType, tokens: true, errorRecovery: false })
  } catch (error) {
    fail(file, `does not parse as a ${sourceType}: ${error.message}`)
  }
  const tokens = []
  let last = 0
  for (const token of ast.tokens) {
    const type = typeof token.type === "string" ? token.type : token.type.label
    if (type === "CommentBlock" || type === "CommentLine") continue
    tokens.push({
      type,
      text: source.slice(token.start, token.end),
      // Only a break between two tokens changes the program: none before the
      // first, and the end of input ends a statement with or without one.
      breakBefore: tokens.length > 0 && type !== "eof" && LINE_BREAK.test(source.slice(last, token.start)),
      start: token.start,
    })
    last = token.end
  }
  return { tokens, comments: ast.comments.map(({ start, end }) => ({ start, end })) }
}

/**
 * `source` with each range in `comments` (sorted, from the tokenizer) cut out
 * by the rules in the header. Comments separated by spaces only are cut as one.
 */
export function cutComments(source, comments) {
  const clusters = []
  for (const { start, end } of comments) {
    const last = clusters[clusters.length - 1]
    if (last && [...source.slice(last.end, start)].every(isSpace)) last.end = end
    else clusters.push({ start, end })
  }
  let out = ""
  let pos = 0
  for (const { start, end } of clusters) {
    let lineStart = start
    while (lineStart > 0 && !isBreak(source[lineStart - 1])) lineStart -= 1
    let lineEnd = end
    while (lineEnd < source.length && !isBreak(source[lineEnd])) lineEnd += 1
    let from = start
    while (from > lineStart && isSpace(source[from - 1])) from -= 1
    let to = end
    while (to < lineEnd && isSpace(source[to])) to += 1
    const nothingBefore = from === lineStart
    const nothingAfter = to === lineEnd
    let replacement = ""
    if (nothingBefore && nothingAfter) {
      from = lineStart
      to = lineEnd + (source.startsWith("\r\n", lineEnd) ? 2 : lineEnd < source.length ? 1 : 0)
    } else if (nothingBefore) {
      // Keep the indentation the comment sat at, for the code that follows it.
      from = start
    } else if (!nothingAfter) {
      replacement = LINE_BREAK.exec(source.slice(start, end))?.[0] ?? " "
    }
    if (from < pos) throw new Error("strip-js-comments: overlapping comment ranges")
    out += source.slice(pos, from) + replacement
    pos = to
  }
  return out + source.slice(pos)
}

/**
 * Throws with the first difference unless `after` has the same tokens as
 * `before`, and its comments are exactly the kept ones of `before`.
 */
export function proveSameTokens(before, after, sourceType, file = "<source>", original = tokenize(before, sourceType, file)) {
  const a = original.tokens
  const stripped = tokenize(after, sourceType, `${file} (stripped)`)
  const b = stripped.tokens
  const kept = original.comments.filter((c) => isKept(before, c)).map((c) => before.slice(c.start, c.end))
  const left = stripped.comments.map((c) => after.slice(c.start, c.end))
  for (let i = 0; i < Math.max(kept.length, left.length); i += 1) {
    if (kept[i] === left[i]) continue
    const at = stripped.comments[i] ? ` at ${where(after, stripped.comments[i].start)}` : ""
    fail(file, `the stripped output's comment ${i} should be ${JSON.stringify(kept[i] ?? "nothing")}, it is ${JSON.stringify(left[i] ?? "nothing")}${at}`)
  }
  const describe = (token, source) =>
    token
      ? `${token.type} ${JSON.stringify(token.text.slice(0, 60))} at ${where(source, token.start)}` +
        (token.breakBefore ? " after a line break" : "")
      : "nothing"
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i]
    const y = b[i]
    if (x && y && x.type === y.type && x.text === y.text && x.breakBefore === y.breakBefore) continue
    fail(file, `stripping comments changed token ${i}: it was ${describe(x, before)}, it is ${describe(y, after)}`)
  }
}

function where(source, offset) {
  const lines = source.slice(0, offset).split(LINE_BREAK)
  return `${lines.length}:${lines[lines.length - 1].length + 1}`
}

/** `source` without comments, proved token-for-token. `cut` is replaceable only so a test can feed a wrong one. */
export function stripJsComments(source, sourceType, file = "<source>", cut = cutComments) {
  const original = tokenize(source, sourceType, file)
  const comments = original.comments.filter((c) => !isKept(source, c))
  if (!comments.length) return source
  const stripped = cut(source, comments)
  proveSameTokens(source, stripped, sourceType, file, original)
  return stripped
}

/**
 * The esbuild plugin. Needs `write: false`: it rewrites `result.outputFiles` in
 * place, so `build.mjs` writes or compares the stripped bytes, and with
 * `{ write: true }` (the watch contexts, which have no caller to do it) writes
 * them itself — only after every output of the build was stripped and proved.
 * `cut` is for a test, as in `stripJsComments`.
 */
export function stripJs({ write = false, cut = cutComments } = {}) {
  return {
    name: "strip-js-comments",
    setup(build) {
      const sourceType = build.initialOptions.format === "esm" ? "module" : "script"
      build.onEnd((result) => {
        if (result.errors.length || !result.outputFiles) return
        result.outputFiles = result.outputFiles.map((output) => {
          if (!/\.(m?js|cjs)$/.test(output.path)) return output
          const text = stripJsComments(output.text, sourceType, path.basename(output.path), cut)
          return { path: output.path, contents: Buffer.from(text), hash: output.hash, text }
        })
        if (!write) return
        for (const output of result.outputFiles) {
          fs.mkdirSync(path.dirname(output.path), { recursive: true })
          fs.writeFileSync(output.path, output.contents)
        }
      })
    },
  }
}
