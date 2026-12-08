/**
 * Facts about a host project that several modules read: its manifest, its
 * package name, its dependencies, and the file names that say which framework
 * it uses.
 *
 * They used to be read in each place that needed them — `config.mjs` and the
 * launcher each parsed `package.json` and each kept a list of Next and Vite
 * config names — and `config.mjs` could not share the start screen's list of
 * dev-script names because the module that holds it shells out to `lsof`. This
 * module is a leaf (it imports nothing of this package and runs nothing), so
 * every one of them can import it.
 *
 * Every reader answers null or false rather than throwing: a project without a
 * readable manifest is a project these facts are absent for.
 */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/** The config files `react-rewrite-cli@0.1.1`'s `detect()` accepts as Next. */
export const NEXT_CONFIG_FILES = Object.freeze(["next.config.js", "next.config.ts", "next.config.mjs"])

/** The config files that `detect()` accepts as Vite. */
export const VITE_CONFIG_FILES = Object.freeze(["vite.config.js", "vite.config.ts"])

/** A Tailwind config at the project root, for a host whose dependency lives in a workspace root. */
export const TAILWIND_CONFIG_FILES = Object.freeze([
  "tailwind.config.js",
  "tailwind.config.ts",
  "tailwind.config.mjs",
  "tailwind.config.cjs",
])

/** The HTML entry pages a dev server serves, where a CDN build of Tailwind is loaded. */
export const HTML_ENTRY_FILES = Object.freeze(["index.html", "public/index.html", "src/index.html"])

/**
 * Tailwind loaded by the page rather than installed: the Play CDN script
 * (`cdn.tailwindcss.com`, v3), the v4 browser build (`@tailwindcss/browser`),
 * or an inline `tailwind.config = {…}` that configures either. Only `<script`
 * tags and that assignment count, so a comment mentioning Tailwind does not.
 */
const TAILWIND_IN_HTML = [
  /<script[^>]+src=["'][^"']*(?:cdn\.tailwindcss\.com|@tailwindcss\/browser|\/tailwindcss(?:@[\d.]+)?(?:\/|["']))/i,
  /\btailwind\.config\s*=\s*\{/,
]

/** Whether an HTML entry page loads Tailwind itself (see `TAILWIND_IN_HTML`). */
export function htmlLoadsTailwind(projectRoot) {
  for (const name of HTML_ENTRY_FILES) {
    let text
    try {
      // The head is enough, but an inline config can sit anywhere; entry pages are small.
      text = fs.readFileSync(path.join(projectRoot, name), "utf8").slice(0, 2_000_000)
    } catch {
      continue
    }
    if (TAILWIND_IN_HTML.some((pattern) => pattern.test(text))) return true
  }
  return false
}

/**
 * The `dev` and `start` families of npm scripts, best first. The start screen
 * offers them in this order and `--dev` resolves to the first one a project
 * has, so the script the CLI runs is the one the screen would have preselected.
 */
export const DEV_SCRIPT_PREFERENCE = Object.freeze(["dev", "develop", "start", "serve"])

/** The parsed `package.json` at the project root, or null. */
export function readManifest(projectRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"))
  } catch {
    return null
  }
}

/** `dependencies` and `devDependencies` together; empty for no manifest. */
export function manifestDependencies(manifest) {
  return { ...manifest?.dependencies, ...manifest?.devDependencies }
}

/** What the project calls itself in `package.json`, or null. */
export function packageNameOf(projectRoot) {
  const name = readManifest(projectRoot)?.name
  return typeof name === "string" && name.length > 0 ? name : null
}

/** Whether any of `names` exists at the project root. */
export function hasRootFile(projectRoot, names) {
  return names.some((name) => fs.existsSync(path.join(projectRoot, name)))
}

const HTML_PAGE = /\.html?$/i
const MAX_NESTED_ENTRIES = 64
const MAX_NESTED_DIRS = 64
const SKIPPED_NESTED_DIRS = new Set([
  "node_modules",
  "Applications",
  "Desktop",
  "Documents",
  "Downloads",
  "Library",
  "Movies",
  "Music",
  "Pictures",
  "Public",
])

function isBroadContainer(dir) {
  const target = path.resolve(dir)
  if (path.dirname(target) === target) return true
  const home = path.resolve(os.homedir())
  if (target === home || target === path.join(home, "Projects")) return true
  const tmp = path.resolve(os.tmpdir())
  if (target === tmp) return true
  try {
    if (fs.realpathSync(target) === fs.realpathSync(tmp)) return true
  } catch {
    // ignore
  }
  return false
}

/**
 * Whether the folder has an HTML page at its top level. Listed rather than
 * stat'ed name by name: a folder macOS guards can refuse `stat` and still list.
 */
export function hasHtmlPage(projectRoot) {
  try {
    return fs
      .readdirSync(projectRoot, { withFileTypes: true })
      .some((entry) => !entry.isDirectory() && HTML_PAGE.test(entry.name))
  } catch {
    return false
  }
}

/**
 * Whether a subfolder of `projectRoot` (within `maxDepth`) holds an HTML page
 * — as a static server's root does when each prototype lives in its own folder
 * (`redesign/t1/index.html`, `t1/index.html`) with no top-level `index.html`.
 * Broad container directories (`/`, `~`, `~/Projects`, tmpdir) are excluded.
 */
export function hasNestedHtmlPage(projectRoot, { maxDepth = 2 } = {}) {
  if (maxDepth < 1 || isBroadContainer(projectRoot)) return false
  const queue = [{ dir: path.resolve(projectRoot), depth: 0 }]
  let visited = 0
  while (queue.length > 0 && visited < MAX_NESTED_DIRS) {
    const { dir, depth } = queue.shift()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    let seen = 0
    for (const entry of entries) {
      if (seen >= MAX_NESTED_ENTRIES) break
      if (entry.name.startsWith(".")) continue
      seen += 1
      if (depth > 0 && !entry.isDirectory() && HTML_PAGE.test(entry.name)) return true
      if (depth < maxDepth && entry.isDirectory() && !SKIPPED_NESTED_DIRS.has(entry.name)) {
        visited += 1
        if (visited <= MAX_NESTED_DIRS) queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 })
      }
    }
  }
  return false
}

/**
 * A project the editor opens as plain HTML: an HTML page at its top level, or
 * prototype subfolders holding HTML pages when there is no `package.json`, and
 * neither React nor Angular among its dependencies. A folder of pages served by
 * a static server usually has no package.json at all, which is why the page
 * and not the manifest is the test.
 */
export function isPlainHtmlProject(projectRoot, manifest = readManifest(projectRoot)) {
  const dependencies = manifestDependencies(manifest)
  if (dependencies.react || dependencies["@angular/core"]) return false
  return hasHtmlPage(projectRoot) || (!manifest && hasNestedHtmlPage(projectRoot))
}
