/**
 * The `/agent` route: hand the session's outbox to the designer's coding agent.
 *
 * There is exactly one transport, and that is the whole design. The editor
 * never talks to a model itself — it writes a brief and wakes an agent the
 * designer is already running, which is why "what leaves your machine" has the
 * short answer it does.
 *
 * The handoff has two halves and needs both. The file under `<stateDir>/requests/`
 * is the durable record — it survives a restart and is there to be read later.
 * The queue push is the trigger: a file nothing watches is a note in a drawer,
 * and an agent only learns of it because it is already parked inside
 * `wait_for_change` when the push lands. Neither half substitutes for the other.
 *
 * ## There was a second transport, and it could never run
 *
 * With `ANTHROPIC_API_KEY` set, this route used to send the selected element
 * and its whole source file to the Anthropic API and apply the SEARCH/REPLACE
 * blocks that came back. It was reachable from one surface — an "Ask AI" box in
 * the inspector's Design tab — and that box is gone, because the Changes tab
 * already carried every note and edit to the same agent with more context and a
 * resolve lifecycle behind it.
 *
 * It would not have run in any case: the path needed the Anthropic SDK, which
 * was never a declared dependency of this package, so its dynamic import could
 * only fail and fall through to the handoff. Deleting it took ~180 lines no
 * request could reach, and the framework-specific editing instructions with
 * them — the agent on the other end of the handoff knows its own codebase
 * better than a prompt written here could tell it.
 */

import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

import { KNOWN_AGENTS } from "../runtime/agent-catalog.mjs"
import { writeFileAtomicAsync } from "../runtime/state-dir.mjs"
import { PERMISSION_POLICIES, SESSION_MODES, cleanConfigMap } from "../runtime/agent-runs.mjs"
import { appName } from "../runtime/app-name.mjs"
import { httpError } from "../runtime/http-error.mjs"
import { agentControl } from "./agent-control.mjs"
import { mcpControl } from "./mcp-control.mjs"
import { resolveNoteFor } from "./mcp.mjs"

/**
 * The selected element, in the host's own vocabulary.
 *
 * The Changes tab sends `selection: null` — its subject is a ledger, not one
 * node — so in practice this writes the "No element was selected." line and the
 * brief carries everything. It stays because the queue entry still has a
 * `selection` field an agent reads, and because the route is a plain POST: a
 * caller that does name an element must get a description of it rather than
 * silence.
 */
function describeSelection(request, framework) {
  const selection = request?.selection
  if (!selection) return "No element was selected."

  // Named as the host's own source names it. Telling an agent the `className`
  // of an element whose template says `class` is a small lie that sends it
  // looking for a JSX attribute in a `.html` file.
  const classAttribute = framework === "react" ? "className" : "class"
  const lines = [
    `- Tag: <${selection.tagName}>`,
    `- Component: ${selection.componentName || "unknown"}`,
    `- ${classAttribute}: ${selection.className || "(none)"}`,
    `- Text: ${selection.text ? JSON.stringify(selection.text) : "(none)"}`,
  ]
  if (selection.rect) {
    const { width, height, x, y } = selection.rect
    lines.push(`- Rendered box: ${width}x${height} at (${x}, ${y})`)
  }
  if (selection.source) {
    lines.push(`- Source: ${selection.source.filePath}:${selection.source.lineNumber}`)
  }
  if (Array.isArray(request.ancestry) && request.ancestry.length > 0) {
    const chain = request.ancestry
      .map((node) => `<${node.tagName}${node.className ? ` class="${node.className}"` : ""}>`)
      .join(" < ")
    lines.push(`- Ancestors (closest first): ${chain}`)
  }
  if (request.url) lines.push(`- Page: ${request.url}`)
  return lines.join("\n")
}

function slugify(value) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return slug || "request"
}

/** How many request files the folder keeps; the oldest beyond it are removed after each write. */
const MAX_REQUEST_FILES = 200

/*
 * The folder holds every brief the designer sent, prompts and notes and the
 * selected markup, so it is 0700 and each file 0600: under the usual 022
 * umask both were readable by every account on the machine. A chmod that
 * fails (a read-only or foreign file system) is not an error.
 */
async function requestsFolder(config) {
  const requestsDir = path.join(config.stateDir, "requests")
  await fs.mkdir(requestsDir, { recursive: true, mode: 0o700 })
  await fs.chmod(requestsDir, 0o700).catch(() => {})
  return requestsDir
}

/*
 * Only the newest MAX_REQUEST_FILES files stay. The names start with an ISO
 * stamp, so their order is the order they were written; only `.md` files are
 * counted, and a file that will not go is left for the next write.
 */
async function pruneRequests(requestsDir) {
  let names
  try {
    names = (await fs.readdir(requestsDir)).filter((name) => name.endsWith(".md")).sort()
  } catch {
    return
  }
  for (const name of names.slice(0, Math.max(0, names.length - MAX_REQUEST_FILES))) {
    await fs.rm(path.join(requestsDir, name), { force: true }).catch(() => {})
  }
}

async function writeHandoff(config, prompt, request) {
  const requestsDir = await requestsFolder(config)
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const suffix = randomBytes(3).toString("hex")
  const file = path.join(requestsDir, `${stamp}-${suffix}-${slugify(prompt)}.md`)

  // The brief IS the request, so the durable record has to hold it.
  //
  // It used to hold only the subject line and a description of the selected
  // element, which was survivable while an "Ask AI" box was the surface that
  // filed these: its prompt WAS the whole intent. The outbox is not like that
  // — its prompt is "3 notes and 2 edits from Dezzi" and every word
  // of substance is in `brief`. Leaving it out left a file on disk recording a
  // count and "No element was selected.", which is not a record of anything.
  const brief = typeof request?.brief === "string" ? request.brief.trim() : ""
  const body = [
    `# Dezzi request`,
    "",
    `Captured ${new Date().toISOString()}`,
    "",
    "## Requested change",
    "",
    prompt,
    "",
    ...(brief ? ["## Brief", "", brief, ""] : []),
    "## Selected element",
    "",
    describeSelection(request, config.host?.framework ?? "react"),
    "",
  ].join("\n")

  await writeFileAtomicAsync(file, body, { mode: 0o600 })
  await pruneRequests(requestsDir)
  const handoffPath = path.relative(config.projectRoot, file)

  const sessionPrompt = typeof request?.sessionPrompt === "string" ? request.sessionPrompt : ""
  const change = {
    // "prompts" is the only surface that files these, and saying so is not a
    // formality: it tells the agent the intent is already written in `brief`
    // rather than something it has to ask about. Anything else reaching this
    // route is a bare POST with no outbox behind it, and `handoffQueue` calls
    // that "unknown" — which is the true answer, and better than inheriting
    // the name of a panel that no longer exists. A chat's send says "chat".
    origin: request?.via === "chat" ? "chat" : request?.via === "run" ? "run" : request?.origin === "prompts" ? "prompts" : undefined,
    prompt,
    brief: typeof request?.brief === "string" ? request.brief : "",
    // Built by the browser, which owns the prefix. A bare POST without one
    // gets no new session: there is no outbox behind it to open one for.
    sessionPrompt,
    url: request?.url ?? null,
    framework: config.host?.framework ?? "react",
    selection: request?.selection ?? null,
    ancestry: Array.isArray(request?.ancestry) ? request.ancestry : [],
    files: filesIn(request),
    handoffPath,
    // An agent may hear from several editors through one endpoint, so each
    // change says which repo it is for; the paths above are relative to it.
    projectRoot: path.resolve(config.projectRoot),
    // The name the editor shows, which is the Mac app's tab name when the
    // person gave one (src/core/app-name.ts), else the folder.
    app: sentAppName(request) ?? appName({ projectRoot: config.projectRoot }),
  }

  /*
   * A send the agent's panel carries into the chat itself (server/mcp-app.mjs)
   * is registered, not queued: queueing it would hand an agent parked in
   * `wait_for_change` the work the chat was just given. Registered, it has an
   * id the chat's agent resolves (the page appends `resolveNote` to the
   * message), so the designer sees it settle like any other send. With no
   * endpoint to register on, the chat still gets the brief, without an id.
   */
  if (request?.via === "chat") {
    let changeId = null
    try {
      changeId = (await mcpControl().register({ ...change, sessionPrompt: "" })).changeId ?? null
    } catch {
      changeId = null
    }
    return {
      ok: true,
      message: "The brief is saved to the handoff file.",
      handoffPath,
      changeId,
      outcome: "recorded",
      resolveNote: changeId ? resolveNoteFor(changeId) : null,
    }
  }

  /*
   * A send Dezzi works itself: the change is registered (born taken)
   * where this editor's runs live and an agent the person installed is
   * started on it (server/agent-control.mjs). A run accepted and then failing
   * is reported on the change, not here; only a run that never started is a
   * refusal, with the brief already safe in the handoff file.
   */
  if (request?.via === "run") {
    const started = await agentControl(config.projectRoot).start({
      change: { ...change, sessionPrompt: "" },
      agentId: request.agentId,
      policy: request.policy ?? "edits",
      session: request.session ?? "new",
      project: request.project ?? null,
      group: request.group ?? null,
      configOptions: request.agentConfig ?? null,
      prompt,
      brief: change.brief,
      items: Array.isArray(request.items) ? request.items : [],
    })
    if (started.status === 400) throw httpError(started.message, 400)
    if (!started.ok) return { ok: false, message: started.message, ...(typeof started.code === "string" ? { code: started.code, next: started.next ?? null } : {}) }
    return {
      ok: true,
      message: `Sent to ${started.agentName}.`,
      handoffPath,
      changeId: started.changeId,
      runId: started.runId,
      outcome: "started",
    }
  }

  // The queue is in-memory and the push is the optional half of the handoff: a
  // failure there must not cost the designer the brief already written to disk.
  // Whichever process serves MCP holds the queue — this editor, or the start
  // screen when MCP stays on between apps — and `deliver` asks the right one.
  const sent = await mcpControl().deliver(change)

  return {
    ok: true,
    message: handoffMessage({ ...sent, newSession: Boolean(sessionPrompt) }),
    handoffPath,
    changeId: sent.changeId,
    // What the message says, as a word a client can branch on without
    // reading the sentence: "delivered", "queued" or "undelivered".
    outcome: sent.outcome,
  }
}

/**
 * What the toast says, and it must not claim more than happened.
 *
 * Three outcomes that look alike from the browser and are not:
 *
 *  - "delivered": an agent is parked in `wait_for_change` right now, so the
 *    click has already woken it;
 *  - "queued": the endpoint is up but nothing is asking yet — real, and it
 *    will arrive;
 *  - "undelivered": nothing serves the queue. `ports.mcp` is `null`, another
 *    process holds the port, the start screen owns it and cannot bind it, or
 *    the start screen did not answer the relay. Nothing will EVER call the
 *    tool for this send, and the only warning about it went to a terminal the
 *    designer is not reading. A "sent!" here is the worst outcome in the
 *    feature: they wait for an agent that cannot hear them.
 *
 * "undelivered" has to say that nothing was edited, because MCP is the only
 * way out of this editor, and that the brief is safe in the handoff file. It
 * does not tell the designer to copy the brief: the Changes tab has already
 * put it on the clipboard and says so itself ("Also copied to the
 * clipboard."). When the start screen is the one not answering, it says that
 * rather than blaming a missing agent that may be attached and waiting.
 *
 * The "new chat" half is said only for a send that asks for one; a bare
 * POST carries no session prompt.
 *
 * Each sentence is true for every target the send could have gone to (round 6
 * review m1). "Queued" means nobody was waiting: whichever agent asks next
 * takes the brief, which may be a chat that does not exist yet, so it names
 * no chat. "Delivered" from a panel that cannot post may have reached a
 * terminal agent, not the chat beside the panel, so it names the agent only.
 * The designer's words are "agent" and "chat", never "session", and not the
 * tool's name. "Checks for new notes", not "asks for changes", which read as the
 * agent asking the designer (round 6 re-review N6).
 */
function handoffMessage({ outcome, cause, newSession }) {
  if (outcome === "undelivered") {
    return cause === "relay-failed"
      ? "The start screen isn’t answering, so no agent got this and nothing was edited. The brief is saved to the handoff file."
      : "No agent is attached over MCP, so nothing was edited. The brief is saved to the handoff file."
  }
  if (outcome === "delivered") {
    return newSession
      ? "Delivered to your agent — it was waiting and is starting a new chat for this."
      : "Delivered to your agent — it was waiting."
  }
  return newSession
    ? "Queued for a new chat. Your agent starts it the next time it checks for new notes."
    : "Queued. Your agent picks this up the next time it checks for new notes."
}

/** The app's name as the editor sent it, on one line and at most 80 characters, or null. */
function sentAppName(request) {
  const name = typeof request?.app === "string" ? request.app.replace(/\s+/g, " ").trim().slice(0, 80) : ""
  return name || null
}

/** Every distinct source file this request touches, for the agent's first read. */
function filesIn(request) {
  const files = new Set()
  const selected = request?.selection?.source?.filePath
  if (typeof selected === "string" && selected) files.add(selected)
  if (Array.isArray(request?.files)) {
    for (const file of request.files) if (typeof file === "string" && file) files.add(file)
  }
  return [...files]
}

export function createAgent(config) {
  return {
    async runAgent(request) {
      const prompt = typeof request?.prompt === "string" ? request.prompt.trim() : ""
      if (!prompt) return { ok: false, message: "Nothing to hand over." }
      if (request.via === "run") {
        // Checked before anything is written: the id picks a program from the
        // catalog, and no string from the request is ever run.
        if (typeof request.agentId !== "string" || !KNOWN_AGENTS.some((agent) => agent.id === request.agentId)) {
          throw httpError("Dezzi does not know that agent.", 400)
        }
        if (request.policy !== undefined && !PERMISSION_POLICIES.includes(request.policy)) {
          throw httpError("Choose what the agent may do: ask, edits or all.", 400)
        }
        if (request.session !== undefined && !SESSION_MODES.includes(request.session)) {
          throw httpError("Choose how each send starts: new or current.", 400)
        }
        if (
          request.project !== undefined &&
          request.project !== null &&
          (typeof request.project !== "string" || (request.project !== "" && request.project !== "current" && !/^proj_[0-9a-f]{12}$/.test(request.project)))
        ) {
          throw httpError("Dezzi does not know that project.", 400)
        }
        if (
          request.group !== undefined &&
          request.group !== null &&
          (typeof request.group !== "string" || (request.group !== "" && !/^grp_[0-9a-f]{12}$/.test(request.group)))
        ) {
          throw httpError("Dezzi does not know that section.", 400)
        }
        if (request.agentConfig !== undefined && request.agentConfig !== null) {
          try {
            cleanConfigMap(request.agentConfig, { strict: true })
          } catch {
            throw httpError("Choose valid agent settings.", 400)
          }
        }
      }

      return writeHandoff(config, prompt, request)
    },
  }
}
