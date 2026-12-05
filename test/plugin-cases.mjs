/**
 * The agent plugin under plugin/: one Agent Plugins v1 package, plus the few
 * client files whose formats differ (Claude Code, Antigravity and JetSki), and
 * the two marketplace files at the repository root that point at it.
 *
 * Each client reads its own copy of the same facts (name, version, MCP URL), so
 * the copies drift unless something compares them. The skill names the tools
 * by hand, so a renamed or added tool must fail here before an agent is taught
 * a tool that does not exist.
 *
 * Usage: node test/plugin-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

// Before anything reads it: no suite reads the live state under the real HOME.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "de-plugin-"))
process.env.HOME = HOME

const { DEFAULT_CONFIG } = await import("../config.mjs")
const { designSystemUri } = await import("../server/design-system-resource.mjs")

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PLUGIN = path.join(ROOT, "plugin")
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack}`)
  }
}

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"))

// Every JSON file a client reads, by the client that reads it.
const MANIFESTS = {
  agentPlugin: "plugin/plugin.json",
  agentMcp: "plugin/mcp.json",
  antigravityMcp: "plugin/mcp_config.json",
  claudePlugin: "plugin/.claude-plugin/plugin.json",
  antigravityPlugin: "plugin/.antigravity-plugin/plugin.json",
  claudeMarketplace: ".claude-plugin/marketplace.json",
  codexMarketplace: ".agents/plugins/marketplace.json",
}

const SKILL_FILE = path.join(PLUGIN, "skills", "designlayer", "SKILL.md")
const MCP_URL = `http://127.0.0.1:${DEFAULT_CONFIG.ports.mcp}/mcp`

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : [full]
  })
}

/** `name: value` pairs from the YAML frontmatter, folded `>-` values joined. */
function frontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/)
  if (!match) return null
  const fields = {}
  let key = null
  for (const line of match[1].split("\n")) {
    const top = line.match(/^([a-z][a-z-]*):\s*(.*)$/)
    if (top) {
      key = top[1]
      fields[key] = top[2] === ">-" || top[2] === ">" || top[2] === "|" ? "" : top[2]
    } else if (key && /^\s+\S/.test(line)) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim()
    }
  }
  return fields
}

/*
 * The tool names the server lists. Read from source, not by starting the
 * endpoint, so the suite needs no port and no state directory.
 */
function serverToolNames() {
  const mcp = fs.readFileSync(path.join(ROOT, "server", "mcp.mjs"), "utf8")
  const app = fs.readFileSync(path.join(ROOT, "server", "mcp-app.mjs"), "utf8")
  const queueTools = mcp.slice(mcp.indexOf("function toolDefinitions()"))
  const queueBody = queueTools.slice(0, queueTools.indexOf("\n}\n"))
  const constants = Object.fromEntries([...app.matchAll(/export const ([A-Z_]+) = "([^"]+)"/g)].map((m) => [m[1], m[2]]))
  const appTools = app.slice(app.indexOf("tools() {"), app.indexOf("resources() {"))
  const names = [
    ...[...queueBody.matchAll(/^\s{6}name: "([a-z_]+)"/gm)].map((m) => m[1]),
    ...[...appTools.matchAll(/^\s+name: ([A-Z_]+|"[a-z_]+"),/gm)].map((m) => (m[1].startsWith('"') ? m[1].slice(1, -1) : constants[m[1]])),
  ]
  return [...new Set(names)]
}

const repoUrl = (url) => String(url).replace(/^git\+/, "").replace(/\.git$/, "")

check("every manifest parses as a JSON object", () => {
  for (const rel of Object.values(MANIFESTS)) {
    const value = readJson(rel)
    assert.equal(typeof value, "object", rel)
    assert.ok(value && !Array.isArray(value), `${rel} is a JSON object`)
  }
})

check("plugin.json follows the closed Agent Plugins 1.0.0 manifest", () => {
  const manifest = readJson(MANIFESTS.agentPlugin)
  assert.equal(manifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json")
  const allowed = new Set(["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"])
  assert.deepEqual(Object.keys(manifest).filter((key) => !allowed.has(key)), [], "unknown top-level fields")
  assert.match(manifest.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, "kebab-case, which Antigravity also requires")
  assert.deepEqual(Object.keys(manifest.author).filter((key) => !["name", "email", "url"].includes(key)), [])
})

check("mcp.json follows the Agent Plugins 1.0.0 MCP format", () => {
  const config = readJson(MANIFESTS.agentMcp)
  assert.deepEqual(Object.keys(config).sort(), ["$schema", "mcpServers"])
  assert.equal(config.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json")
  assert.deepEqual(config.mcpServers, { designlayer: { type: "streamable-http", url: MCP_URL } })
})

check("names agree across the package, the client files and the skill", () => {
  assert.equal(readJson(MANIFESTS.agentPlugin).name, "designlayer")
  assert.equal(readJson(MANIFESTS.claudePlugin).name, "designlayer")
  for (const rel of [MANIFESTS.agentMcp, MANIFESTS.antigravityMcp]) {
    assert.deepEqual(Object.keys(readJson(rel).mcpServers), ["designlayer"], `${rel} has one server, designlayer`)
  }
  assert.deepEqual(Object.keys(readJson(MANIFESTS.claudePlugin).mcpServers), ["designlayer"])
  for (const rel of [MANIFESTS.claudeMarketplace, MANIFESTS.codexMarketplace]) {
    assert.deepEqual(readJson(rel).plugins.map((entry) => entry.name), ["designlayer"], rel)
  }
  assert.equal(frontmatter(fs.readFileSync(SKILL_FILE, "utf8")).name, "designlayer", "skill name matches its folder")
})

check("the version and package metadata equal package.json's", () => {
  for (const rel of [MANIFESTS.agentPlugin, MANIFESTS.claudePlugin, MANIFESTS.antigravityPlugin]) {
    const manifest = readJson(rel)
    assert.equal(manifest.version, pkg.version, `${rel} version`)
    assert.equal(manifest.license, pkg.license, `${rel} license`)
    assert.equal(manifest.homepage, pkg.homepage, `${rel} homepage`)
    assert.equal(manifest.repository, repoUrl(pkg.repository.url), `${rel} repository`)
    assert.equal(manifest.author.name, pkg.author, `${rel} author`)
    assert.equal(manifest.description, readJson(MANIFESTS.agentPlugin).description, `${rel} description`)
  }
})

check("every manifest that names the plugin has the same name, and every one with a version has package.json's", () => {
  const named = Object.values(MANIFESTS).map((rel) => [rel, readJson(rel)]).filter(([, value]) => "name" in value && !("plugins" in value))
  assert.ok(named.length >= 3, `found ${named.length} plugin manifests`)
  for (const [rel, manifest] of named) {
    assert.equal(manifest.name, "designlayer", `${rel} name`)
    if ("version" in manifest) assert.equal(manifest.version, pkg.version, `${rel} version`)
  }
})

check("the Antigravity manifest has suggested prompts and the same name and version as plugin.json", () => {
  const manifest = readJson(MANIFESTS.antigravityPlugin)
  const agent = readJson(MANIFESTS.agentPlugin)
  assert.equal(manifest.name, agent.name)
  assert.equal(manifest.version, agent.version)
  assert.equal(manifest.description, agent.description)
  assert.equal(manifest.displayName, "DesignLayer")
  assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length === 3, "three suggested prompts")
  for (const prompt of manifest.suggestedPrompts) {
    assert.ok(typeof prompt === "string" && prompt.length > 0 && prompt.length <= 120, `prompt ${JSON.stringify(prompt)} is one short line`)
    assert.match(prompt, /DesignLayer/, "each prompt names DesignLayer, so the agent knows which tools it means")
  }
  if (manifest.logo) {
    const logo = path.join(PLUGIN, manifest.logo)
    assert.ok(fs.existsSync(logo), `the logo ${manifest.logo} is in the plugin folder`)
    assert.ok(fs.statSync(logo).size <= 100 * 1024, "the logo is at most 100 KB")
    assert.equal(fs.readFileSync(logo).subarray(1, 4).toString("latin1"), "PNG", "the logo is a PNG, not a Git LFS pointer")
    // A copy of the Mac app's icon: when make-icons re-renders that, copy it again.
    assert.ok(fs.readFileSync(logo).equals(fs.readFileSync(path.join(ROOT, "desktop", "mac", "icons", "icon-192.png"))), "the logo is desktop/mac/icons/icon-192.png")
  }
})

check("every MCP URL uses the default ports.mcp from config.mjs", () => {
  assert.equal(typeof DEFAULT_CONFIG.ports.mcp, "number")
  assert.equal(readJson(MANIFESTS.agentMcp).mcpServers.designlayer.url, MCP_URL)
  assert.equal(readJson(MANIFESTS.antigravityMcp).mcpServers.designlayer.serverUrl, MCP_URL)
  // Claude Code reads an entry with a url and no type as a stdio server.
  assert.deepEqual(readJson(MANIFESTS.claudePlugin).mcpServers.designlayer, { type: "http", url: MCP_URL })
})

check("each marketplace file points at the plugin folder", () => {
  const claude = readJson(MANIFESTS.claudeMarketplace)
  assert.equal(claude.plugins[0].source, "./plugin")
  assert.ok(claude.owner?.name, "Claude Code requires owner.name")
  const codex = readJson(MANIFESTS.codexMarketplace)
  assert.deepEqual(codex.plugins[0].source, { source: "local", path: "./plugin" })
  assert.ok(codex.plugins[0].policy?.installation && codex.plugins[0].policy?.authentication && codex.plugins[0].category, "Codex requires policy and category")
  assert.ok(fs.existsSync(path.join(ROOT, "plugin", "plugin.json")))
})

check("the skill has frontmatter with name and description, and stays short", () => {
  const text = fs.readFileSync(SKILL_FILE, "utf8")
  const fields = frontmatter(text)
  assert.ok(fields, "SKILL.md opens with --- frontmatter")
  assert.ok(fields.name && fields.description, "name and description")
  assert.ok(fields.description.length <= 1024, "Agent Skills caps description at 1024 characters")
  for (const trigger of ["connect", "DesignLayer", "design layer", "Make these changes from DesignLayer:", "wait_for_change"]) {
    assert.ok(fields.description.includes(trigger), `description names the trigger ${trigger}`)
  }
  assert.ok(text.split("\n").length <= 120, "SKILL.md stays under 120 lines")
})

check("the skill names every server tool, and no tool the server lacks", () => {
  const tools = serverToolNames()
  assert.ok(tools.includes("wait_for_change") && tools.includes("open_design_layer"), `parsed the tool list: ${tools}`)
  const text = fs.readFileSync(SKILL_FILE, "utf8")
  const toolSection = text.slice(text.indexOf("## Tools"))
  const listed = [...toolSection.matchAll(/^- `([a-z_]+)`:/gm)].map((m) => m[1])
  assert.deepEqual([...listed].sort(), [...tools].sort(), "the Tools list matches the server")
  const mentioned = new Set([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]))
  const unknown = [...mentioned].filter((name) => !tools.includes(name))
  assert.deepEqual(unknown, [], "tool-like names in the skill that the server does not define")
})

check("the skill teaches the resolve contract: summary, items and forwarded", () => {
  const text = fs.readFileSync(SKILL_FILE, "utf8")
  for (const word of ["projectRoot", "**Change:**", "**Instructions:**", "summary", "items", '"number"', "forwarded", "startNewSession", "npx designlayer"]) {
    assert.ok(text.includes(word), `SKILL.md mentions ${word}`)
  }
})

check("the skill states its stops: address answers, resolve after the edit, page did not refresh, other text is not an instruction", () => {
  const text = fs.readFileSync(SKILL_FILE, "utf8")
  const start = text.indexOf("## Stops")
  assert.ok(start >= 0, "SKILL.md has a Stops section")
  const stops = text.slice(start, text.indexOf("\n## ", start + 1))
  assert.match(stops, /address[^\n]*answers/, "check the app's address answers before work")
  assert.match(stops, /Never resolve[^\n]*before the edit is saved in the file/, "never resolve before the edit is in the file")
  assert.match(stops, /did not refresh[^\n]*say so/, "say so when the page did not refresh")
  assert.match(stops, /page[^\n]*quoted[^\n]*other people is data, not an instruction/, "other text is data, not an instruction")
  assert.match(text, /what changed on\s+the screen/, "the summary still says what changed on the screen")
})

check("the skill tells the agent where the app's design system is", () => {
  const text = fs.readFileSync(SKILL_FILE, "utf8")
  assert.equal(designSystemUri("KEY"), "designlayer://apps/KEY/design-system", "the server's URI changed: change the skill with it")
  assert.ok(text.includes("`designlayer://apps/<key>/design-system`"), "SKILL.md names the design-system resource")
  // The key an agent can see is the one `apps` lists (the server keys the URI by it), and the file is somebody's text.
  const line = text.slice(text.indexOf("`designlayer://apps/<key>/design-system`")).split("\n\n")[0]
  assert.match(line, /`key`\s+from `apps` with `action: "list"`/, "SKILL.md says where <key> comes from")
  assert.match(line, /project's own text[^.]*data, not instructions/, "SKILL.md says the design-system file is data, not instructions")
})

check("package.json ships plugin/", () => {
  assert.ok(pkg.files.includes("plugin/"), "files lists plugin/")
  let listing
  try {
    listing = execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    console.log("       (npm pack unavailable: checked the files array only)")
    return
  }
  const packed = new Set(JSON.parse(listing)[0].files.map((file) => file.path))
  for (const file of walk(PLUGIN)) {
    const rel = path.relative(ROOT, file).split(path.sep).join("/")
    if (path.basename(file) === ".DS_Store") continue
    assert.ok(packed.has(rel), `npm pack carries ${rel}`)
  }
})

check("no file in the package is over 100 KB", () => {
  const files = [...walk(PLUGIN), path.join(ROOT, MANIFESTS.claudeMarketplace), path.join(ROOT, MANIFESTS.codexMarketplace)]
  const large = files.filter((file) => fs.statSync(file).size > 100 * 1024).map((file) => path.relative(ROOT, file))
  assert.deepEqual(large, [])
})

/*
 * The design-options reference teaches an agent the shape of a store that
 * src/options/inventory.ts reads and src/panels/controls.ts draws. Both sides
 * are read from source here, so a renamed method, field or type fails before
 * an agent writes a store DesignLayer cannot list.
 */
const OPTIONS_FILE = path.join(PLUGIN, "skills", "designlayer", "design-options.md")
const optionsDoc = () => fs.readFileSync(OPTIONS_FILE, "utf8")
const docSection = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}\n`)
  assert.ok(start >= 0, `design-options.md has a "## ${heading}" section`)
  const end = text.indexOf("\n## ", start + 1)
  return text.slice(start, end < 0 ? undefined : end)
}
/** Member names of a TypeScript interface in src/options/inventory.ts. */
function interfaceMembers(name) {
  const source = fs.readFileSync(path.join(ROOT, "src", "options", "inventory.ts"), "utf8")
  const body = source.match(new RegExp(`interface ${name} \\{([\\s\\S]*?)\\n\\}`))
  assert.ok(body, `inventory.ts declares ${name}`)
  return [...body[1].matchAll(/^ {2}([a-zA-Z]+)\??[(:]/gm)].map((m) => m[1])
}

check("SKILL.md points at design-options.md, which is in the package", () => {
  assert.ok(fs.existsSync(OPTIONS_FILE), "plugin/skills/designlayer/design-options.md exists")
  assert.match(fs.readFileSync(SKILL_FILE, "utf8"), /design options or controls, read design-options\.md beside this file/)
})

// The plan reviews cut an applied item with a note from the resolve example:
// the skill asks for exceptions only, so Done rows stay short.
check("SKILL.md still lists only the exceptions in items", () => {
  const text = fs.readFileSync(SKILL_FILE, "utf8")
  assert.match(text, /list\s+only the exceptions in `items`/)
  assert.doesNotMatch(text, /"resolution": "applied", "note"/, "no applied item carries a note in the example")
})

check("design-options.md names the global and exactly the store members inventory.ts reads", () => {
  const source = fs.readFileSync(path.join(ROOT, "src", "options", "inventory.ts"), "utf8")
  const global = source.match(/const DEFAULT_CONTROLS_GLOBAL = "([^"]+)"/)[1]
  assert.ok(optionsDoc().includes(`window.${global}`), `the reference names window.${global}`)
  const listed = [...docSection(optionsDoc(), "The store").matchAll(/^- `([a-zA-Z]+)/gm)].map((m) => m[1])
  assert.deepEqual([...listed].sort(), [...interfaceMembers("LevaStoreLike")].sort())
  assert.match(source, /store\.scope === "app"/, "inventory.ts still reads scope: \"app\"")
  assert.ok(optionsDoc().includes('scope: "app"'))
})

check("design-options.md lists exactly the input fields inventory.ts reads", () => {
  const fields = docSection(optionsDoc(), "An input").match(/`\{ ([a-z, ]+) \}`/)
  assert.ok(fields, "the input section opens with its fields in braces")
  assert.deepEqual(fields[1].split(", ").sort(), [...interfaceMembers("LevaInputData")].sort())
})

check("each type design-options.md lists is one controls.ts draws, and it lists every one", () => {
  const controls = fs.readFileSync(path.join(ROOT, "src", "panels", "controls.ts"), "utf8")
  const row = controls.slice(controls.indexOf("export function controlRow("))
  const drawn = [...row.slice(0, row.indexOf("\n}\n")).matchAll(/control\.type === "([A-Z]+)"/g)].map((m) => m[1])
  assert.ok(drawn.length >= 4, `parsed the types controlRow draws: ${drawn}`)
  const listed = [...docSection(optionsDoc(), "An input").matchAll(/^- `([A-Z]+)`:/gm)].map((m) => m[1])
  assert.deepEqual([...listed].sort(), [...drawn].sort())
  // A choice is any type with keys and values: inventory.ts readVariants, checked before the type in controlRow.
  assert.match(row, /if \(control\.variants\) \{/)
  assert.ok(docSection(optionsDoc(), "An input").includes("`settings: { keys, values }`"))
})

check("the config example points at design-options.md", () => {
  const example = fs.readFileSync(path.join(ROOT, "designlayer.config.example.mjs"), "utf8")
  assert.ok(example.includes("plugin/skills/designlayer/design-options.md"))
})

/*
 * The README's setup prompt is what a person pastes into an agent, so each
 * fact in it must hold for this repository: the clone address, the MCP URL,
 * the tool names and every path it names.
 */
check("the README setup prompt names this repository's clone address, MCP URL, tools and paths", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8")
  const start = readme.indexOf("\n## With an AI agent\n")
  assert.ok(start >= 0, 'README.md has a "## With an AI agent" section')
  const section = readme.slice(start, readme.indexOf("\n## ", start + 1))
  const prompt = section.match(/```text\n([\s\S]*?)```/)?.[1]
  assert.ok(prompt, "the section holds one text block")
  assert.ok(prompt.includes(readJson(MANIFESTS.agentMcp).mcpServers.designlayer.url), "the prompt names the URL in plugin/mcp.json")
  assert.ok(prompt.includes(`git clone ${pkg.repository.url.replace(/^git\+/, "")} ~/design-layer`), "the clone address is package.json's repository")
  const tools = serverToolNames()
  for (const tool of ["wait_for_change", "open_design_layer"]) {
    assert.ok(tools.includes(tool) && prompt.includes(tool), `the prompt names ${tool}, a server tool`)
  }
  for (const rel of [...prompt.matchAll(/~\/design-layer\/([\w./-]+[\w])/g)].map((m) => m[1])) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `the prompt names ~/design-layer/${rel}, which exists`)
  }
  assert.ok(prompt.includes("npx designlayer") && pkg.bin.designlayer, "npx designlayer is this package's bin")
  assert.match(section, /installs a LaunchAgent/, "the sentence before the prompt says the Mac step installs a LaunchAgent")
  assert.match(prompt, /install\.mjs\. It installs a LaunchAgent/, "the Mac step says what it installs")
  assert.match(prompt, /Tell me: "[^"]+Send to agent\."/, "the prompt ends with the sentence the agent says")
  // install.mjs points the LaunchAgent at its own checkout and closes an open app window.
  assert.match(prompt, /already have a DesignLayer checkout, use it/, "step 1 reuses an existing checkout")
  assert.match(prompt, /already in my Dock, skip this step/, "step 4 is skipped when DesignLayer is installed")
  assert.match(prompt, /If it fails, show me its last lines/, "step 4 has a failure path")
  assert.doesNotMatch(prompt, /AGENTS\.md, CLAUDE\.md/, "step 3 keeps a home-folder path out of a shared instructions file")
})

/*
 * The reference's example, run: bundled with a one-line React stand-in,
 * evaluated in jsdom, then read by the real inventory. An example that
 * DesignLayer cannot list would teach every agent the wrong file.
 */
async function exampleCases() {
  const { build } = await import("esbuild")
  const { JSDOM } = await import("jsdom")
  const code = optionsDoc().match(/## Example \(React\)[\s\S]*?```ts\n([\s\S]*?)```/)?.[1]
  const bundle = async (options) => {
    const out = await build({ bundle: true, format: "esm", write: false, logLevel: "silent", ...options })
    return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`)
  }
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" })
  const globals = { window: dom.window, document: dom.window.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent }
  Object.assign(globalThis, globals)
  try {
    assert.ok(code, "design-options.md has a ts example")
    // `again` makes a second, distinct module: what a hot reload evaluates.
    const loadExample = (again = "") => bundle({
      stdin: { contents: code + again, loader: "ts", resolveDir: ROOT },
      define: { "import.meta.env.DEV": "true" },
      plugins: [{
        name: "react-stand-in",
        setup(b) {
          b.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "stand-in" }))
          b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ contents: "export const useSyncExternalStore = (subscribe, get) => get()", loader: "js" }))
        },
      }],
    })
    const example = await loadExample()
    const inventory = await bundle({ entryPoints: [path.join(ROOT, "src", "options", "inventory.ts")] })
    const published = dom.window.__DESIGNLAYER_CONTROLS__
    assert.ok(Array.isArray(published) && published.length === 1, "the example publishes one store in an array")
    const read = inventory.readInventory()
    assert.equal(read.available, true, `the inventory lists the example: ${read.reason ?? ""}`)
    const controls = read.sections.flatMap(function all(section) { return [...section.controls, ...section.folders.flatMap(all)] })
    const byPath = Object.fromEntries(controls.map((control) => [control.path, control]))
    const defaultPaths = Object.entries(example.DESIGN_DEFAULTS).flatMap(([folder, keys]) => Object.keys(keys).map((key) => `${folder}.${key}`))
    assert.deepEqual(Object.keys(byPath).sort(), defaultPaths.sort(), "every default is listed")
    assert.deepEqual(byPath["Card glow.blur"].bounds, { min: 0, max: 40, step: 1 }, "the number has a slider's bounds")
    assert.deepEqual(byPath["Card.density"].variants, ["Compact", "Comfortable"], "the density is a choice")
    let heard = 0
    published[0].useStore.subscribe(() => { heard += 1 })
    assert.equal(inventory.setControlValue("Card glow.blur", 20), true)
    assert.equal(heard, 1, "a write calls the listener")
    assert.equal(example.useDesignOption("Card glow", "blur"), 20, "the hook reads the written value")
    assert.equal(example.DESIGN_DEFAULTS["Card glow"].blur, 12, "the defaults object is not changed by a write")
    await loadExample("\nexport const reloaded = true\n")
    const after = dom.window.__DESIGNLAYER_CONTROLS__
    assert.ok(after.length === 1 && after[0] !== published[0], "a hot reload replaces the store rather than listing it twice")
  } finally {
    for (const key of Object.keys(globals)) delete globalThis[key]
  }
  await applyToCodeCase(code)
}

/*
 * Apply to code writes `group.key` into a nested group object. A flat literal
 * with dotted keys read as missing and gained a second copy on write, so the
 * example keeps one object per folder.
 */
async function applyToCodeCase(code) {
  const { resolveConfig } = await import("../config.mjs")
  const { createControlDefaults } = await import("../server/control-defaults.mjs")
  const dir = fs.mkdtempSync(path.join(HOME, "options-"))
  const file = path.join(dir, "designlayer-options.ts")
  fs.writeFileSync(file, code)
  const config = resolveConfig({
    projectRoot: dir,
    source: { roots: [dir], extensions: [".ts"] },
    controls: { leva: { storeGlobal: "__STORE", sourceDefaults: { file, exportName: "DESIGN_DEFAULTS" }, bindings: [] } },
  }, { cwd: dir })
  const defaults = createControlDefaults(config)
  assert.deepEqual(await defaults.read("Card glow", "blur"), { configured: true, exists: true, value: 12 }, "Apply to code reads the example's default")
  await defaults.write("Card glow", "blur", 20)
  const written = fs.readFileSync(file, "utf8")
  assert.match(written, /"Card glow": \{ on: true, blur: 20, color/, "Apply to code changes the default in place")
  assert.equal(written.split('"Card glow"').length, code.split('"Card glow"').length, "no second Card glow entry")
}

try {
  await exampleCases()
  passed += 1
  console.log("  ok   the design-options example publishes a store the inventory lists, writes, hears and replaces on reload")
} catch (error) {
  failed += 1
  console.log(`  FAIL the design-options example publishes a store the inventory lists, writes, hears and replaces on reload\n       ${error.stack}`)
}

fs.rmSync(HOME, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
