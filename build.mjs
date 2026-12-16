#!/usr/bin/env node
/**
 * Bundles the dezzi overlay, and the tokens the start screen needs.
 *
 * The overlay output is concatenated onto the vendored React Rewrite bundle by
 * the package runtime, so it must be a self-contained IIFE with no imports and
 * no globals beyond the bridge it reads from `window`.
 *
 * The tokens output exists because `src/core/tokens.ts` is the only source of
 * colour in this package and the start screen is served by plain ESM, before
 * any bundling happens and with no TypeScript loader in the process. Emitting
 * the same module twice — once into the browser IIFE, once as ESM Node can
 * import — is what lets the front door wear the chrome without a second copy
 * of the values.
 */

import { build } from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import zlib from "node:zlib"

import { guardBoardFrames } from "./runtime/board-frame.mjs"
import { statSignature, writeBuildStamp } from "./runtime/bundle-stamp.mjs"
import { patchSonner } from "./tools/sonner-plugin.mjs"
import { stripCss } from "./tools/strip-css-comments.mjs"
import { PARSER_FILE, stripJs } from "./tools/strip-js-comments.mjs"

const root = path.dirname(fileURLToPath(import.meta.url))
const tsconfig = path.join(root, "tsconfig.json")
const watch = process.argv.includes("--watch")
const check = process.argv.includes("--check")
const ifStale = process.argv.includes("--if-stale")
const brotli = promisify(zlib.brotliCompress)
const BOARD_FRAME_FILE = path.join(root, "runtime", "board-frame.mjs")
const BR_STAMPS_FILE = path.join(root, "dist", ".br-stamps.json")


/**
 * React's own dead-code probe, removed — because this bundle is not minified.
 *
 * `react-dom/index.js` ships a `checkDCE()` that hands ITSELF to React
 * DevTools, which reads the function back with `Function.prototype.toString`
 * and looks for the literal `'^_^'`. The string sits in a branch that only runs
 * in development, so a production build is supposed to have dropped it — and
 * unminified, esbuild folds the condition to `if (false)` and leaves the body
 * sitting there in plain sight. The hook then reports, on every single
 * page load and twice:
 *
 *   React is running in production mode, but dead code elimination has not
 *   been applied.
 *
 * It is a false positive — the branch is genuinely unreachable — but the probe
 * cannot tell, and two console errors from a tool whose job is to sit quietly
 * beside somebody else's app is not a cost worth paying. The alternatives are
 * worse: `minifySyntax` clears it by comma-joining and re-declaring the
 * editor's OWN code, and turning `minify` on gives up a readable `dist/` (see
 * `shared` below) for one vendored string.
 *
 * Exact-once, in the spirit of `runtime/vendor-patch.mjs`: a React release that
 * renames or duplicates the probe should stop the build rather than quietly
 * stop being handled here.
 */
const PROBE = "throw new Error('^_^');"
const dropReactDceProbe = {
  name: "drop-react-dce-probe",
  setup(build) {
    build.onLoad({ filter: /[\\/]node_modules[\\/]react-dom[\\/](index|client)\.js$/ }, (args) => {
      const source = fs.readFileSync(args.path, "utf8")
      const first = source.indexOf(PROBE)
      if (first === -1 || source.indexOf(PROBE, first + PROBE.length) !== -1) {
        throw new Error(`react-dom no longer carries exactly one DCE probe: ${args.path}`)
      }
      return { contents: source.replace(PROBE, ""), loader: "js" }
    })
  },
}

/*
 * The toaster's React half, kept out of the editor bundle.
 *
 * React, ReactDOM and Sonner are ~740KB of what would otherwise be one blocking
 * script, and their only user is the toaster, which loads with the first
 * message. Even unevaluated they were parsed with the rest on every load that
 * had no code cache yet — the cold load and the first reload — and a blocking
 * script's parse is time the host's own modules wait behind. So they are the
 * second target below, an ES module the launcher serves beside the overlay
 * (`runtime/launcher.mjs`), and `core/toast.ts` imports it by the versioned
 * URL the overlay names. The import left in this bundle, for a page that names
 * none, is pointed at the same route unversioned rather than compiled in.
 */
const lazyToaster = {
  name: "lazy-toaster",
  setup(build) {
    build.onResolve({ filter: /^\.\/toaster-view$/ }, () => ({ path: "/__dezzi/toaster.js", external: true }))
  },
}

const LAZY_CHUNKS = [
  { key: "avatar", file: "avatar.js", entry: "src/core/avatar.ts" },
  { key: "board", file: "board.js", entry: "src/board/index.ts" },
  { key: "options", file: "options.js", entry: "src/panels/controls.ts" },
  { key: "designSystem", file: "design-system.js", entry: "src/panels/inspector/tab-design-system.ts" },
  { key: "actions", file: "actions.js", entry: "src/panels/inspector/tab-annotations.ts" },
  { key: "annotationsCanvas", file: "annotations-canvas.js", entry: "src/annotations/canvas.ts" },
  { key: "find", file: "find.js", entry: "src/shell/find.ts" },
  { key: "toolbarStories", file: "toolbar-stories.js", entry: "src/shell/toolbar-stories.ts" },
  { key: "appChooser", file: "app-chooser.js", entry: "src/panels/app-chooser.ts" },
  { key: "lintMarkers", file: "lint-markers.js", entry: "src/lint/markers.ts" },
  { key: "layerMenu", file: "layer-menu.js", entry: "src/canvas/layer-menu.ts" },
  { key: "inspectorSections", file: "inspector-sections.js", entry: "src/panels/inspector/sections-bundle.ts" },
  { key: "shortcutsCss", file: "shortcuts-css.js", entry: "src/core/css/shortcuts.ts" },
]

/**
 * Modules that live in `dist/dezzi.js` and are shared with `dist/chunks/*.js`
 * through `globalThis.__DEZZI_SHARED__` so every singleton (`store`, `commands`,
 * `toast`, `focus`, `annotations/store`, `token-picker`, `color-popover`, …)
 * has exactly one live instance across the IIFE and all lazy ESM chunks.
 */
const SHARED_MODULES = [
  "src/annotations/actions.ts",
  "src/annotations/agent-run.ts",
  "src/annotations/change-state.ts",
  "src/annotations/edit-words.ts",
  "src/annotations/handover.ts",
  "src/annotations/identify.ts",
  "src/annotations/journal.ts",
  "src/annotations/landing.ts",
  "src/annotations/options.ts",
  "src/annotations/output.ts",
  "src/annotations/sketch.ts",
  "src/annotations/store.ts",
  "src/annotations/types.ts",
  "src/board/frames.ts",
  "src/board/pages.ts",
  "src/canvas/modifiers.ts",
  "src/canvas/spacing-handles.ts",
  "src/core/accent-colors.ts",
  "src/core/accent.ts",
  "src/core/app-name.ts",
  "src/core/app-scope.ts",
  "src/core/arrange.ts",
  "src/core/bridge.ts",
  "src/core/clipboard.ts",
  "src/core/color-math.ts",
  "src/core/commands.ts",
  "src/core/component-usage.ts",
  "src/core/config.ts",
  "src/core/context.ts",
  "src/core/css-slots.ts",
  "src/core/css/panels.ts",
  "src/core/css/toolbar.ts",
  "src/core/design-system.ts",
  "src/core/dom.ts",
  "src/core/element-target.ts",
  "src/core/focus.ts",
  "src/core/format.ts",
  "src/core/icon-set.ts",
  "src/core/icons.ts",
  "src/core/keymap.ts",
  "src/core/lazy-chunks.ts",
  "src/core/motion.ts",
  "src/core/prefs.ts",
  "src/core/react-owner.ts",
  "src/core/resolve.ts",
  "src/core/responsive.ts",
  "src/core/scroll.ts",
  "src/core/sizing.ts",
  "src/core/store.ts",
  "src/core/swap-mark.ts",
  "src/core/toast.ts",
  "src/core/tokens.ts",
  "src/core/tooltip.ts",
  "src/core/top-layer.ts",
  "src/core/withdraw.ts",
  "src/libraries/store.ts",
  "src/lint/store.ts",
  "src/options/panel.ts",
  "src/options/store.ts",
  "src/panels/inspector/color-popover.ts",
  "src/panels/inspector/field.ts",
  "src/panels/inspector/multi.ts",
  "src/panels/inspector/token-picker.ts",
  "src/panels/layers.ts",
  "src/panels/page-reporter.ts",
  "src/shell/agent-host.ts",
  "src/shell/desk.ts",
  "src/shell/insets.ts",
  "src/shell/shell.ts",
]

const SHARED_MODULES_SET = new Set(SHARED_MODULES)
const LAZY_CHUNKS_FILE = path.join(root, "src", "core", "lazy-chunks.ts")
const CHUNK_RUNTIME_FILE = path.join(root, "src", "core", "chunk-runtime.ts")

const sharedExportsCache = new Map()
async function runtimeExportsOf(rel) {
  let cached = sharedExportsCache.get(rel)
  if (!cached) {
    cached = build({
      absWorkingDir: root,
      entryPoints: [path.join(root, rel)],
      bundle: false,
      format: "esm",
      write: false,
      metafile: true,
      tsconfig,
      logLevel: "silent",
    }).then((res) => Object.values(res.metafile.outputs)[0]?.exports ?? [])
    sharedExportsCache.set(rel, cached)
  }
  return cached
}

/**
 * Replaces `src/core/lazy-chunks.ts` with the browser dynamic-import loader and
 * `src/core/chunk-runtime.ts` with the live `globalThis.__DEZZI_SHARED__` table
 * inside `dist/dezzi.js` only. Unit tests bundling `src/` directly do not run
 * this plugin and keep synchronous imports.
 */
const lazyChunksPlugin = {
  name: "lazy-chunks",
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]core[\\/](lazy-chunks|chunk-runtime)\.ts$/ }, (args) => {
      const resolved = path.resolve(args.path)
      if (resolved === LAZY_CHUNKS_FILE) {
        const filesMap = Object.fromEntries(LAZY_CHUNKS.map((c) => [c.key, c.file]))
        return {
          contents: [
            `const CHUNK_FILES = ${JSON.stringify(filesMap)};`,
            `const loaded = Object.create(null);`,
            `const pending = Object.create(null);`,
            `const retries = Object.create(null);`,
            `export function getChunkSync(name) { return loaded[name] ?? null; }`,
            `export function loadChunk(name) {`,
            `  if (loaded[name]) return Promise.resolve(loaded[name]);`,
            `  if (!pending[name]) {`,
            `    const base = window.__DEZZI_CHUNKS__?.[name] ?? "/__dezzi/chunks/" + CHUNK_FILES[name];`,
            `    const n = retries[name] || 0;`,
            `    const url = n > 0 ? base + (base.includes("?") ? "&" : "?") + "retry=" + n : base;`,
            `    pending[name] = import(url).then(`,
            `      (mod) => { loaded[name] = mod; return mod; },`,
            `      (err) => { delete pending[name]; retries[name] = n + 1; throw err; }`,
            `    );`,
            `  }`,
            `  return pending[name];`,
            `}`,
            `export function preloadChunk(name) {`,
            `  if (loaded[name] || pending[name]) return;`,
            `  void loadChunk(name).catch(() => {});`,
            `}`,
          ].join("\n"),
          loader: "js",
          resolveDir: path.dirname(LAZY_CHUNKS_FILE),
        }
      }
      if (resolved === CHUNK_RUNTIME_FILE) {
        const imports = SHARED_MODULES.map((rel, i) => {
          const spec = path.relative(path.dirname(CHUNK_RUNTIME_FILE), path.join(root, rel)).split(path.sep).join("/")
          return `import * as m${i} from ${JSON.stringify(spec.startsWith(".") ? spec : `./${spec}`)};`
        })
        const entries = SHARED_MODULES.map((rel, i) => `  ${JSON.stringify(rel)}: m${i},`)
        return {
          contents: [
            ...imports,
            `export function installChunkRuntime() {`,
            `  globalThis.__DEZZI_SHARED__ = {`,
            ...entries,
            `  };`,
            `}`,
          ].join("\n"),
          loader: "js",
          resolveDir: path.dirname(CHUNK_RUNTIME_FILE),
        }
      }
      return null
    })
  },
}

/**
 * Redirects any import from a `SHARED_MODULES` path inside a lazy ESM chunk to
 * read its live runtime exports from `globalThis.__DEZZI_SHARED__`.
 */
const useSharedRuntime = {
  name: "use-shared-runtime",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer || !args.path.startsWith(".")) return null
      const base = path.resolve(path.dirname(args.importer), args.path)
      for (const suffix of ["", ".ts", "/index.ts"]) {
        const rel = path.relative(root, base + suffix).split(path.sep).join("/")
        if (SHARED_MODULES_SET.has(rel)) {
          return { path: rel, namespace: "dezzi-shared" }
        }
      }
      return null
    })
    b.onLoad({ filter: /.*/, namespace: "dezzi-shared" }, async (args) => {
      const names = await runtimeExportsOf(args.path)
      const safeNames = names.filter((n) => n !== "default" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n))
      const lines = [`const __m = globalThis.__DEZZI_SHARED__[${JSON.stringify(args.path)}];`]
      if (safeNames.length > 0) {
        lines.push(`export const { ${safeNames.join(", ")} } = __m;`)
      }
      if (names.includes("default")) {
        lines.push(`export default __m.default;`)
      }
      return { contents: lines.join("\n"), loader: "js" }
    })
  },
}

// Sonner's two bundle-time patches (the stylesheet it injects into the host
// document, and the height it measures through a transform) live in
// `tools/sonner-plugin.mjs`, shared with the demo tools that bundle the toaster.

/*
 * The editor script is readable and carries no prose. It is not minified: the
 * names, the indentation and one statement per line stay, so a stack trace
 * from someone's page or a look at what the browser got reads like the source.
 * Its comments do not ship — the stylesheets' (`tools/strip-css-comments.mjs`)
 * and the code's (`tools/strip-js-comments.mjs`), which esbuild keeps inside
 * expressions when it is not minifying and which were a tenth of the editor
 * script's gzip. The prose lives in `src/`, beside the code it explains.
 *
 * Every target builds with `write: false`: `run()` writes, and `--check`
 * compares, the bytes the strip produced and proved token-for-token.
 */
const shared = {
  absWorkingDir: root,
  bundle: true,
  sourcemap: false,
  minify: false,
  legalComments: "none",
  write: false,
  // esbuild's own size summary would report the bytes before the strip; the
  // "Built" line below reports what was written.
  logLevel: "warning",
  tsconfig,
  /*
   * React reads `process.env.NODE_ENV`, and there is no `process` in a browser.
   *
   * It arrives with Sonner, which draws the editor's toast (`core/toast.ts`) —
   * the one React root in a package that is otherwise plain DOM. Without this
   * the bundle throws `process is not defined` while it is still evaluating,
   * before a line of the editor runs, so this is load-bearing rather than an
   * optimisation. `production` also drops React's dev-only warnings, which are
   * about a tree the person using this editor does not own and cannot act on.
   *
   * Nothing else in `src/` reads `process`. If something ever does, this will
   * quietly rewrite it too, which is the trade a `define` always makes.
   */
  define: { "process.env.NODE_ENV": '"production"' },
}

export const TARGETS = [
  {
    label: "dezzi bundle",
    outfile: path.join(root, "dist", "dezzi.js"),
    // Only the script every proxied page loads loses its comments; the toaster,
    // lazy chunks and the token module ship as esbuild writes them.
    strip: true,
    options: {
      ...shared,
      entryPoints: [path.join(root, "src", "index.ts")],
      format: "iife",
      platform: "browser",
      target: ["chrome110", "safari16"],
      // The stylesheets ship without their prose comments — see the plugin.
      plugins: [lazyToaster, lazyChunksPlugin, stripCss],
    },
  },
  {
    label: "early boot shim",
    outfile: path.join(root, "dist", "early-boot.js"),
    strip: true,
    options: {
      ...shared,
      entryPoints: [path.join(root, "src", "early-boot.ts")],
      format: "iife",
      platform: "browser",
      target: ["chrome110", "safari16"],
      plugins: [stripCss],
    },
  },
  ...LAZY_CHUNKS.map((chunk) => ({
    label: `chunk ${chunk.file}`,
    outfile: path.join(root, "dist", "chunks", chunk.file),
    options: {
      ...shared,
      entryPoints: [path.join(root, chunk.entry)],
      format: "esm",
      platform: "browser",
      target: ["chrome110", "safari16"],
      plugins: [useSharedRuntime, lazyToaster, stripCss],
    },
  })),
  {
    label: "toaster module",
    outfile: path.join(root, "dist", "toaster.js"),
    options: {
      ...shared,
      entryPoints: [path.join(root, "src", "core", "toaster-view.ts")],
      format: "esm",
      platform: "browser",
      target: ["chrome110", "safari16"],
      // Only this target pulls React and Sonner in; the token module is data.
      plugins: [dropReactDceProbe, patchSonner, stripCss],
    },
  },
  {
    label: "token module",
    outfile: path.join(root, "dist", "tokens.mjs"),
    options: {
      ...shared,
      entryPoints: [path.join(root, "src", "core", "tokens.ts")],
      format: "esm",
      platform: "neutral",
    },
  },
  {
    // The avatar for the pages Node renders (the start screen, the Mac desk)
    // and for the icon generator. The editor bundles the same source itself.
    label: "avatar module",
    outfile: path.join(root, "dist", "avatar.mjs"),
    options: {
      ...shared,
      entryPoints: [path.join(root, "src", "core", "avatar.ts")],
      format: "esm",
      platform: "neutral",
    },
  },
]

/*
 * What a passing build compiled from, for `runtime/bundle-stamp.mjs`: the
 * files esbuild read, plus this script, the plugins it loads and the parser
 * the comment strip tokenizes with, which esbuild never sees as inputs but
 * which decide the output all the same.
 */
const BUILD_FILES = [
  fileURLToPath(import.meta.url),
  tsconfig,
  BOARD_FRAME_FILE,
  path.join(root, "tools", "sonner-plugin.mjs"),
  path.join(root, "tools", "strip-css-comments.mjs"),
  path.join(root, "tools", "strip-js-comments.mjs"),
  PARSER_FILE,
]

function compressBrotli11(buffer) {
  return brotli(buffer, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
    },
  })
}

function precompressedJobs(built) {
  const jobs = []
  const byPath = new Map(built.map(({ target, fresh }) => [target.outfile, fresh]))
  const dezziPath = path.join(root, "dist", "dezzi.js")
  const dezziFresh = byPath.get(dezziPath)
  if (dezziFresh) {
    jobs.push({
      key: "chrome.br",
      brPath: path.join(root, "dist", "chrome.br"),
      sourcePath: dezziPath,
      guardPath: BOARD_FRAME_FILE,
      plain: Buffer.from(guardBoardFrames(`${dezziFresh.toString("utf8")}\n;\n`)),
    })
  }
  const toasterPath = path.join(root, "dist", "toaster.js")
  const toasterFresh = byPath.get(toasterPath)
  if (toasterFresh) {
    jobs.push({
      key: "toaster.js.br",
      brPath: path.join(root, "dist", "toaster.js.br"),
      sourcePath: toasterPath,
      guardPath: null,
      plain: toasterFresh,
    })
  }
  const chunksDir = path.join(root, "dist", "chunks")
  for (const { target, fresh } of built) {
    if (target.outfile.startsWith(`${chunksDir}${path.sep}`) && target.outfile.endsWith(".js")) {
      const rel = path.relative(path.join(root, "dist"), target.outfile).split(path.sep).join("/")
      jobs.push({
        key: `${rel}.br`,
        brPath: `${target.outfile}.br`,
        sourcePath: target.outfile,
        guardPath: null,
        plain: fresh,
      })
    }
  }
  return jobs
}

function precompressedAreCurrent(jobs) {
  let stamps
  try {
    stamps = JSON.parse(fs.readFileSync(BR_STAMPS_FILE, "utf8"))
  } catch {
    return false
  }
  if (!stamps || typeof stamps !== "object") return false
  return jobs.every((job) => {
    const entry = stamps[job.key]
    if (!entry || typeof entry !== "object") return false
    if (entry.source !== statSignature(job.sourcePath)) return false
    if (job.guardPath && entry.guard !== statSignature(job.guardPath)) return false
    return entry.br === statSignature(job.brPath)
  })
}

async function writePrecompressedAssets(jobs) {
  const results = await Promise.all(
    jobs.map(async (job) => {
      const compressed = await compressBrotli11(job.plain)
      fs.mkdirSync(path.dirname(job.brPath), { recursive: true })
      fs.writeFileSync(job.brPath, compressed)
      return [
        job.key,
        {
          source: statSignature(job.sourcePath),
          ...(job.guardPath ? { guard: statSignature(job.guardPath) } : {}),
          br: statSignature(job.brPath),
        },
      ]
    })
  )
  const stamps = Object.fromEntries(results)
  fs.writeFileSync(BR_STAMPS_FILE, `${JSON.stringify(stamps, null, 2)}\n`)
}

/**
 * A target's options, with the comment strip last when the target asks for it,
 * so it sees esbuild's final output. Without the strip nothing else writes in
 * watch mode, so esbuild does.
 */
const withStrip = (target, write = false) =>
  target.strip
    ? { ...target.options, plugins: [...(target.options.plugins ?? []), stripJs({ write })] }
    : { ...target.options, write }

async function run() {
  const inputs = [...BUILD_FILES]
  const built = []
  let mainSrcInputs = null
  const chunksDir = path.join(root, "dist", "chunks")
  // Every target is built and stripped before any is written or compared, so
  // a strip that fails on one target leaves all of `dist/` as it was.
  for (const target of TARGETS) {
    const result = await build({ ...withStrip(target), outfile: target.outfile, metafile: true })
    const targetInputs = Object.keys(result.metafile.inputs)
    const realInputs = targetInputs.filter((file) => !file.startsWith("dezzi-shared:"))
    inputs.push(...realInputs.map((file) => path.resolve(root, file)))
    const outInputs = Object.values(result.metafile.outputs)[0]?.inputs ?? {}
    const emittedSrc = Object.entries(outInputs)
      .filter(([file, info]) => file.startsWith("src/") && info.bytesInOutput > 0)
      .map(([file]) => file)
    if (target.outfile === path.join(root, "dist", "dezzi.js")) {
      mainSrcInputs = new Set(emittedSrc)
    } else if (mainSrcInputs && target.outfile.startsWith(`${chunksDir}${path.sep}`)) {
      const dupes = emittedSrc.filter((file) => mainSrcInputs.has(file))
      if (dupes.length > 0) {
        throw new Error(
          `${target.label} duplicates modules already in dist/dezzi.js (${dupes.join(", ")}). ` +
            "Add them to SHARED_MODULES in build.mjs so singletons are never split."
        )
      }
    }
    built.push({ target, fresh: Buffer.from(result.outputFiles?.[0]?.contents ?? new Uint8Array()) })
  }

  let anyRebuilt = false
  for (const { target, fresh } of built) {
    if (!check && !ifStale) {
      fs.mkdirSync(path.dirname(target.outfile), { recursive: true })
      fs.writeFileSync(target.outfile, fresh)
      console.log(`Built ${path.relative(process.cwd(), target.outfile)} (${fresh.length} bytes)`)
      continue
    }

    const exists = fs.existsSync(target.outfile)
    const onDisk = exists ? fs.readFileSync(target.outfile) : null
    if (onDisk && fresh.equals(onDisk)) {
      if (check) console.log(`PASS ${target.label} compiles and matches dist/ (${fresh.length} bytes)`)
      continue
    }

    if (ifStale) {
      fs.mkdirSync(path.dirname(target.outfile), { recursive: true })
      fs.writeFileSync(target.outfile, fresh)
      anyRebuilt = true
      continue
    }

    if (!exists) {
      console.error(`FAIL ${target.label} is missing — run \`npm run build\``)
      process.exit(1)
    }
    console.error(
      `FAIL ${target.label} is stale — dist/ is ${onDisk.length} bytes, ` +
        `src/ compiles to ${fresh.length}. Run \`npm run build\`.`
    )
    process.exit(1)
  }

  if (!check) {
    const jobs = precompressedJobs(built)
    if (!ifStale || anyRebuilt || !precompressedAreCurrent(jobs)) {
      await writePrecompressedAssets(jobs)
    }
    if (ifStale && anyRebuilt) console.log("REBUILT")
  }

  // Only reached when every target built or matched: the stamp vouches for a
  // `dist/` that is known to be what these inputs compile to, and nothing else.
  writeBuildStamp(root, inputs, TARGETS.map((target) => target.outfile), BUILD_FILES)
}

// Imported (the strip suite builds the editor target without the strip, to
// compare the two programs), this file only exports `TARGETS`.
const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))

if (isMain && watch) {
  const { context } = await import("esbuild")
  for (const target of TARGETS) {
    const ctx = await context({ ...withStrip(target, true), outfile: target.outfile })
    await ctx.watch()
  }
  console.log("Watching dezzi sources…")
} else if (isMain) {
  await run()
}
