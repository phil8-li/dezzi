/**
 * Pure helpers shared by the local-agent runtime and the apps that embed it.
 *
 * This folder (`runtime/local-agents/`) is the canonical local-agent runtime:
 * it imports nothing outside itself and nothing outside Node, so another app
 * can copy it byte for byte. Every helper here is pure or touches only the
 * file it is given.
 *
 *   helper                   what
 *   -----------------------  ---------------------------------------------------------
 *   isLoopbackOrigin/Host    the one loopback rule (localhost, 127.0.0.1, ::1)
 *   nativeRoot               a folder's real path, in the case on disk
 *   isGitSegment             a path segment that names the repository folder
 *   safeSessionUrl           a chat link that may cross to a browser, or null
 *   expandSessionUrlTemplate a `{sessionId}` / `{cwd}` / `{cwdBase64}` template, checked
 *   resolveSessionUrl        user template, then a running server, then public deep links
 *   isAutoMode               a mode that makes changes without asking
 *   formatUiConfigOptions    ACP `configOptions` as UI controls (Model, Effort, …)
 *   toolCallWords            what a person reads for one tool call (live and step forms)
 *   QUESTION_LINE            the "Question:" line an agent may end its turn on
 *   plainText                an agent's markdown as one plain paragraph
 *   capRunText               text cut to a byte limit, with a line that says so
 *   relativeTo/relativeText  paths written relative to the project and "~"
 *   writeFileAtomic          a whole-file write through a temp file and a rename
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

// ── Loopback ───────────────────────────────────────────────────────────────

/** Whether a full origin or URL names a loopback host. */
export function isLoopbackOrigin(value) {
  if (typeof value !== "string" || value.length === 0) return false
  try {
    const host = new URL(value).hostname.replace(/^\[|\]$/g, "")
    return host === "localhost" || host === "127.0.0.1" || host === "::1"
  } catch {
    return false
  }
}

/**
 * Whether a `Host` header (`localhost:3000`, no scheme), a bare hostname or an
 * origin names a loopback host. The same rule as `isLoopbackOrigin`.
 */
export function isLoopbackHost(value) {
  if (typeof value !== "string" || value.length === 0) return false
  return isLoopbackOrigin(value.includes("://") ? value : `http://${value}`)
}

// ── Paths ──────────────────────────────────────────────────────────────────

/** The real path of `projectRoot` (links resolved, the case on disk), else the resolved path. */
export function nativeRoot(projectRoot) {
  if (typeof projectRoot !== "string" || projectRoot.length === 0) return ""
  try {
    return fs.realpathSync.native(projectRoot)
  } catch {
    return path.resolve(projectRoot)
  }
}

/** True for a path segment that names the repository folder, in any case. */
export function isGitSegment(segment) {
  const lower = String(segment).toLowerCase()
  return lower === ".git" || /^git~\d+$/.test(lower)
}

const cut = (value, limit) => {
  if (typeof value !== "string") return null
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

/** A path the agent reported, relative to the project, or null when it is outside. */
export function relativeTo(roots, p) {
  if (typeof p !== "string" || !p) return null
  if (!path.isAbsolute(p)) {
    const normal = path.posix.normalize(p.split(path.sep).join("/"))
    return normal.startsWith("../") || normal === ".." ? null : normal
  }
  for (const root of roots) {
    const rel = path.relative(root, p)
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/")
  }
  return null
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `folder` where it stands as a whole path, not as the start of a longer name (`/p` in `/p-2`). */
const wholePath = (folder) => new RegExp(`${escapeRegExp(folder)}(?![\\w\\-/\\\\]|\\.\\w)`, "g")

/**
 * `text` with every absolute path under a project root written relative to
 * it, the bare root as ".", and then the person's home folder as "~": views
 * carry no absolute path, and an agent's words and tool titles name both.
 */
export function relativeText(roots, text, homes = []) {
  let out = String(text ?? "")
  for (const root of roots) {
    if (!root || root.length < 2) continue
    out = out.split(`${root}${path.sep}`).join("").replace(wholePath(root), ".")
  }
  for (const home of homes) out = out.split(`${home}${path.sep}`).join(`~${path.sep}`).replace(wholePath(home), "~")
  return out
}

// ── Session links ──────────────────────────────────────────────────────────

const MAX_SESSION_URL_CHARS = 2_048
/** Desktop app schemes a session link may use without a user template. */
export const SAFE_APP_SCHEMES = Object.freeze(["codex:", "claude:", "claude-cli:", "cursor:", "opencode:", "vscode:", "zed:", "antigravity:"])
const SAFE_SCHEME_SET = new Set(SAFE_APP_SCHEMES)
const BLOCKED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "chrome:",
  "chrome-extension:",
  "view-source:",
  "smb:",
  "afp:",
  "nfs:",
  "ssh:",
  "ftp:",
  "ms-msdt:",
  "shortcuts:",
  "applescript:",
  "devtools:",
])

/**
 * Validates a chat session link before it can cross to the browser.
 * Allows https:, loopback http:, and known desktop app URI schemes (or any
 * non-blocked custom scheme when `allowCustomSchemes` is set for an explicit
 * user template). Returns the normalized URL string, or null when unsafe.
 */
export function safeSessionUrl(value, { allowCustomSchemes = false } = {}) {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_SESSION_URL_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const protocol = parsed.protocol.toLowerCase()
  if (BLOCKED_SCHEMES.has(protocol)) return null
  if (protocol === "https:") {
    return parsed.hostname ? parsed.href : null
  }
  if (protocol === "http:") {
    return isLoopbackHost(parsed.hostname) ? parsed.href : null
  }
  if (SAFE_SCHEME_SET.has(protocol) || (allowCustomSchemes && /^[a-z][a-z0-9+.-]*:$/.test(protocol))) {
    return parsed.hostname || parsed.pathname.replace(/^\/+/, "") ? parsed.href : null
  }
  return null
}

/** Public deep links of agents whose apps document one. */
export const PUBLIC_SESSION_TEMPLATES = Object.freeze({
  codex: "codex://threads/{sessionId}",
  claude: "claude://resume?session={sessionId}&cwd={cwd}",
})

/** A session link template expanded and checked, or null. */
export function expandSessionUrlTemplate(template, { sessionId, cwd }, { allowCustomSchemes = false } = {}) {
  if (typeof template !== "string" || !template.trim() || !sessionId) return null
  const dir = typeof cwd === "string" ? cwd : ""
  const expanded = template
    .trim()
    .replaceAll("{sessionId}", encodeURIComponent(sessionId))
    .replaceAll("{cwd}", encodeURIComponent(dir))
    .replaceAll("{cwdBase64}", Buffer.from(dir, "utf8").toString("base64url"))
  return safeSessionUrl(expanded, { allowCustomSchemes })
}

/**
 * A clickable chat session link, generic across local agents:
 *   1. `userTemplate` (the person's own; custom schemes allowed)
 *   2. `probeServer({ agentId, sessionId, cwd })`, a running local server that knows the session
 *   3. `templates[agentId]`, a public deep link
 * Never throws; null when none applies.
 */
export async function resolveSessionUrl({ agentId, sessionId, cwd = "", userTemplate = null, probeServer = null, templates = PUBLIC_SESSION_TEMPLATES } = {}) {
  if (typeof sessionId !== "string" || !sessionId) return null
  if (userTemplate) {
    const url = expandSessionUrlTemplate(userTemplate, { sessionId, cwd }, { allowCustomSchemes: true })
    if (url) return url
  }
  if (typeof probeServer === "function") {
    try {
      const url = safeSessionUrl(await probeServer({ agentId, sessionId, cwd }))
      if (url) return url
    } catch {
      /* a server that cannot answer is not a link */
    }
  }
  const known = templates?.[agentId]
  return known ? expandSessionUrlTemplate(known, { sessionId, cwd }) : null
}

// ── Modes and session settings ─────────────────────────────────────────────

const AUTO_MODE = /accept|bypass|yolo|auto|dangerous|full[-_ ]?access|dont[-_ ]?ask|no[-_ ]?ask/i

/** True for a mode (`{ id, name? }`) that makes changes without asking. */
export const isAutoMode = (mode) => AUTO_MODE.test(mode?.id ?? "") || AUTO_MODE.test(mode?.name ?? "")

const EFFORT_ID_RE = /^(thought_level|effort|reasoning_effort|thinking|variant|__variant)$/i

function formatEffortName(value) {
  const s = String(value ?? "").trim()
  if (!s) return "Default"
  return s.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())
}

function configOptionRank(opt) {
  if (opt.category === "model" || opt.id === "model") return 0
  if (opt.category === "thought_level" || EFFORT_ID_RE.test(opt.id)) return 1
  return 2
}

/**
 * Turns raw ACP `configOptions` into UI-ready harness controls:
 *   - filters auto-approve modes (the permission policy governs those);
 *   - splits `<base>/<variant>` model suffixes into a separate Effort control
 *     when the harness does not already advertise a dedicated thought_level option;
 *   - orders Model, Effort, then any remaining harness options.
 */
export function formatUiConfigOptions(rawOptions) {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) return []
  const items = rawOptions.map((opt) => ({
    ...opt,
    options: Array.isArray(opt.options) ? opt.options.map((choice) => ({ ...choice })) : undefined,
  }))
  const hasEffort = items.some((opt) => opt.category === "thought_level" || EFFORT_ID_RE.test(opt.id))
  let syntheticEffort = null
  const out = []

  for (const opt of items) {
    if (opt.type === "boolean") {
      out.push({
        id: opt.id,
        name: opt.name,
        description: opt.description ?? null,
        category: opt.category ?? null,
        type: "boolean",
        currentValue: opt.currentValue === true,
      })
      continue
    }
    if (!Array.isArray(opt.options) || opt.options.length === 0) continue
    const isMode = opt.category === "mode" || opt.id === "mode"
    let choices = isMode ? opt.options.filter((choice) => !isAutoMode({ id: choice.value, name: choice.name })) : opt.options
    let currentValue = opt.currentValue

    const isModel = opt.category === "model" || opt.id === "model"
    if (isModel && !hasEffort) {
      const valueSet = new Set(choices.map((choice) => choice.value))
      const variantsByModel = {}
      const baseChoices = []
      for (const choice of choices) {
        const slash = choice.value.lastIndexOf("/")
        if (slash > 0) {
          const base = choice.value.slice(0, slash)
          const suffix = choice.value.slice(slash + 1)
          if (valueSet.has(base) && suffix && choice.name.toLowerCase().endsWith(`(${suffix.toLowerCase()})`)) {
            variantsByModel[base] ??= []
            variantsByModel[base].push({ value: suffix, name: formatEffortName(suffix) })
            continue
          }
        }
        baseChoices.push(choice)
      }
      if (Object.keys(variantsByModel).length > 0) {
        choices = baseChoices
        let currentVariant = ""
        if (typeof currentValue === "string") {
          const slash = currentValue.lastIndexOf("/")
          if (slash > 0) {
            const base = currentValue.slice(0, slash)
            const suffix = currentValue.slice(slash + 1)
            if (variantsByModel[base]?.some((entry) => entry.value === suffix)) {
              currentValue = base
              currentVariant = suffix
            }
          }
        }
        syntheticEffort = {
          id: "__variant",
          name: "Effort",
          description: "How much reasoning effort the model spends.",
          category: "thought_level",
          type: "select",
          currentValue: currentVariant,
          options: [],
          variantsByModel,
        }
      }
    }

    if (choices.length < 2) continue
    if (!choices.some((choice) => choice.value === currentValue)) currentValue = choices[0].value
    out.push({
      id: opt.id,
      name: opt.name,
      description: opt.description ?? null,
      category: opt.category ?? null,
      type: "select",
      currentValue,
      options: choices.map((choice) => ({
        value: choice.value,
        name: choice.name,
        ...(choice.description ? { description: choice.description } : {}),
        ...(choice.group ? { group: choice.group } : {}),
      })),
    })
  }
  if (syntheticEffort) out.push(syntheticEffort)
  return out.sort((a, b) => configOptionRank(a) - configOptionRank(b))
}

// ── Words for a person ─────────────────────────────────────────────────────

const ACTIVITY_LIMIT = 120
const TITLE_LIMIT = 200

/** File kinds: the live form and the step form, each before the call's path. */
const FILE_WORDS = Object.freeze({
  read: ["Reading", "Read"],
  edit: ["Editing", "Edit"],
  delete: ["Deleting", "Delete"],
  move: ["Moving", "Move"],
})
/** Kinds whose words name no file. */
const KIND_WORDS = Object.freeze({
  search: ["Searching the project", "Search the project"],
  fetch: ["Fetching a page", "Fetch a page"],
})
/**
 * Tool names we know, matched on the name's end so a server prefix
 * ("dezzi-run_") does not matter. Kept short on purpose: any other name
 * reads "Using {name}" as the agent wrote it.
 */
const NAMED_TOOLS = Object.freeze([
  ["resolve_change", "Reporting the result to Dezzi", "Report the result to Dezzi"],
  ["get_change", "Reading the change", "Read the change"],
  ["update_change", "Reporting progress", "Report progress"],
  ["tool_find", "Loading tools", "Load tools"],
  ["skill", "Loading a skill", "Load a skill"],
  ["todowrite", "Planning the work", "Plan the work"],
])

/** `name` ends with `end` as a whole word: `dezzi-run_resolve_change`, not `myskill`. */
function endsWithName(name, end) {
  const lower = name.toLowerCase()
  if (!lower.endsWith(end)) return false
  const before = lower.slice(0, -end.length)
  return before === "" || /[^a-z0-9]$/.test(before)
}

/**
 * What a person reads for one tool call, in two forms: `live` for a run
 * card's second line while the call is in progress ("Reading src/App.jsx"),
 * or null when there is nothing to say yet, and `step` for its line in the
 * log ("Read src/App.jsx"), status-neutral because the row carries a check or
 * a cross. Pure: `call` is a run view's tool call, `roots` the project's
 * roots, `homes` the folders written as "~".
 *
 * The agent's own title wins when it reads as words (it has whitespace and
 * is not just one of the call's paths). An agent that titles a call with its
 * tool's name ("read", "bash"), a bare path or "" has it put in words from
 * the call's kind, paths and command instead.
 */
export function toolCallWords(call, { roots = [], homes = [] } = {}) {
  const kind = typeof call?.kind === "string" ? call.kind : "other"
  const title = relativeText(roots, typeof call?.title === "string" ? call.title : "", homes).trim()
  const paths = []
  for (const p of [...(call?.locations ?? []).map((l) => l?.path), ...(call?.diffs ?? []).map((d) => d?.path)]) {
    if (typeof p !== "string" || !p) continue
    let shown = relativeTo(roots, p) ?? relativeText(roots, p, homes)
    // Views carry no absolute path: one outside the project and the home folder is not named.
    if (path.isAbsolute(shown)) shown = "a file outside the project"
    if (!paths.includes(shown)) paths.push(shown)
  }
  const words = (live, step) => ({ live: live ? cut(live, ACTIVITY_LIMIT) : null, step: cut(step, TITLE_LIMIT) })
  if (/\s/.test(title) && !paths.includes(title)) return words(title, title)
  const file = FILE_WORDS[kind]
  if (file) {
    // A bare-path title (a result label) names the file when no location does.
    if (paths.length === 0 && title && /[/.]/.test(title) && !/\s/.test(title)) paths.push(title)
    const [doing, does] = file
    if (paths.length === 0) return words(call?.status === "pending" ? null : `${doing} a file`, `${does} a file`)
    const more = paths.length - 1
    const target = more === 0 ? paths[0] : more === 1 ? `${paths[0]} and 1 more file` : `${paths[0]} and ${more} more files`
    return words(`${doing} ${target}`, `${does} ${target}`)
  }
  if (kind === "execute") {
    const command = relativeText(roots, typeof call?.command === "string" ? call.command : "", homes).trim()
    return command ? words(`Running ${command}`, `Run ${command}`) : words("Running a command", "Run a command")
  }
  if (KIND_WORDS[kind]) return words(...KIND_WORDS[kind])
  if (title) {
    const named = NAMED_TOOLS.find(([end]) => endsWithName(title, end))
    return named ? words(named[1], named[2]) : words(`Using ${title}`, `Use ${title}`)
  }
  return words(null, "Use a tool")
}

/** A line that starts with "Question:", a list mark and emphasis around the word allowed; never a quote. */
export const QUESTION_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?Question:(?:\*\*|__)?\s*(.+?)\s*$/i

/** The agent's words as one plain paragraph: no fences, headings, emphasis or list marks. */
export function plainText(markdown) {
  return String(markdown ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

/** A brief larger than this is cut before it reaches the agent. */
export const MAX_RUN_BRIEF_BYTES = 200 * 1024

/** `text` cut to `maxBytes` (UTF-8), with a line that says so. */
export function capRunText(text, what = "text", { maxBytes = MAX_RUN_BRIEF_BYTES } = {}) {
  const value = typeof text === "string" ? text : ""
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value
  return `${Buffer.from(value, "utf8").subarray(0, maxBytes).toString("utf8")}\n\n[cut: the ${what} was longer than ${maxBytes / 1024} KB]`
}

// ── Files ──────────────────────────────────────────────────────────────────

/** The mode a private record is written with, and the mode of a folder made for it. */
export const PRIVATE_FILE_MODE = 0o600
export const PRIVATE_DIR_MODE = 0o700

/*
 * Beside the target, so the rename stays on one file system; unique per write,
 * because one process can write the same file twice before the first rename
 * lands; a dotfile ending in `.tmp`, so a reader listing `*.json` never parses it.
 */
function temporaryFor(file) {
  return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`)
}

/**
 * Writes `text` to `file` so a reader sees the old file or the new one, never
 * half of either. Makes the folder (with `dirMode`) first. `mode` applies to
 * the temp file at creation, before it holds any content. Throws what the
 * file system threw, after removing the temp file.
 */
export function writeFileAtomic(file, text, { mode, dirMode } = {}) {
  const temp = temporaryFor(file)
  try {
    fs.mkdirSync(path.dirname(file), dirMode === undefined ? { recursive: true } : { recursive: true, mode: dirMode })
    fs.writeFileSync(temp, text, mode === undefined ? "utf8" : { encoding: "utf8", mode })
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      /* nothing else to try */
    }
    throw error
  }
}
