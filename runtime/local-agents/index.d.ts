/**
 * Types of the local-agent runtime (index.mjs). Every export of index.mjs is
 * declared here; test/local-agents-cases.mjs fails on one that is not.
 */

// ── catalog.mjs ────────────────────────────────────────────────────────────

export type AgentId = "cloudcode" | "jetski" | "agy" | "gemini" | "cursor" | "claude" | "codex"

export interface CatalogAgent {
  readonly id: AgentId
  readonly name: string
  readonly command: string
  readonly args: readonly string[]
  /** The person's own CLI, for an ACP adapter row. */
  readonly cli?: string
  /** The npm package that holds the ACP adapter. */
  readonly package?: string
  /** The agent's app may run an OpenCode-compatible local HTTP server. */
  readonly localServer?: "opencode"
}

export interface AdapterInfo {
  cli: string
  package: string
  cliFound: boolean
}

export interface DetectedAgent {
  id: string
  name: string
  command: string
  args: string[]
  installed: boolean
  /** Absolute, or null when not installed. */
  path: string | null
  adapter: AdapterInfo | null
  /** Set when an identity hook refused the command's file. */
  wrongBinary?: "command"
}

/** An identity hook: `false` marks `file` as the wrong program. */
export type IdentityHook = (file: string, agent: CatalogAgent, role: "command" | "cli") => boolean

export interface DetectOptions {
  env?: Record<string, string | undefined>
  extraDirs?: string[]
  identity?: IdentityHook | null
}

export interface IdentitySigns {
  readonly helpSigns: readonly RegExp[]
  readonly notHelp?: readonly RegExp[]
}

export type HelpAnswer =
  | { ok: true; text: string }
  | { ok: false; reason: "timeout" | "blocked-by-os" | "missing-binary" | "spawn-failed"; message: string }

export type IdentityAnswer = { ok: true } | { ok: false; reason: "wrong-binary" | "blocked-by-os"; role: "command" | "cli"; file: string; message: string }

export declare const KNOWN_AGENTS: readonly CatalogAgent[]
export declare const IDENTITY_SIGNS: Readonly<Record<string, IdentitySigns>>
export declare function isSearchableDir(dir: unknown): boolean
export declare function resolveOnPath(command: string, options?: { env?: Record<string, string | undefined>; extraDirs?: string[] }): string | null
export declare function detectAgents(options?: DetectOptions): DetectedAgent[]
export declare function findAgent(id: string, options?: DetectOptions): DetectedAgent | null
export declare function localServerOf(id: string): "opencode" | null
export declare function helpMatches(help: string, signs: IdentitySigns | null | undefined): boolean
export declare function isBlockedExit(exit?: { code?: number | null; signal?: string | null }, stderr?: string): boolean
export declare function readHelp(file: string, options?: { env?: Record<string, string | undefined>; timeoutMs?: number }): Promise<HelpAnswer>
export declare function checkAgentIdentity(
  row: DetectedAgent,
  options?: {
    env?: Record<string, string | undefined>
    extraDirs?: string[]
    signs?: Readonly<Record<string, IdentitySigns>>
    read?: (file: string, options: { env: Record<string, string | undefined>; timeoutMs: number }) => Promise<HelpAnswer>
    timeoutMs?: number
  }
): Promise<IdentityAnswer>

// ── env.mjs ────────────────────────────────────────────────────────────────

export type Env = Record<string, string | undefined>

export declare const AGENT_DIRS: readonly string[]
export declare const PRIVATE_ENV: RegExp
export declare function loginShellPath(env?: Env, options?: { timeoutMs?: number; homeVar?: string }): Promise<string | null>
export declare function resetLoginShellPath(): void
export declare function agentEnvironment(env?: Env, options?: { extraDirs?: string[]; askShell?: (env: Env) => Promise<string | null> | string | null; homeVar?: string }): Promise<Env>
export declare function agentEnv(env: Env | null | undefined, options?: { drop?: RegExp }): Record<string, string>

// ── helpers.mjs ────────────────────────────────────────────────────────────

export interface ConfigChoice {
  value: string
  name: string
  description?: string
  group?: string
}

export type ConfigOption =
  | { id: string; name: string; description: string | null; category: string | null; type: "boolean"; currentValue: boolean }
  | { id: string; name: string; description: string | null; category: string | null; type: "select"; currentValue: string; options: ConfigChoice[]; legacyModel?: boolean }

export type UiConfigOption =
  | { id: string; name: string; description: string | null; category: string | null; type: "boolean"; currentValue: boolean }
  | {
      id: string
      name: string
      description: string | null
      category: string | null
      type: "select"
      currentValue: string
      options: ConfigChoice[]
      /** Only on the synthetic `__variant` (Effort) control. */
      variantsByModel?: Record<string, Array<{ value: string; name: string }>>
    }

export interface ToolCallWords {
  live: string | null
  step: string | null
}

export declare const SAFE_APP_SCHEMES: readonly string[]
export declare const PUBLIC_SESSION_TEMPLATES: Readonly<Record<string, string>>
export declare const QUESTION_LINE: RegExp
export declare const MAX_RUN_BRIEF_BYTES: number
export declare const PRIVATE_FILE_MODE: number
export declare const PRIVATE_DIR_MODE: number
export declare function isLoopbackOrigin(value: unknown): boolean
export declare function isLoopbackHost(value: unknown): boolean
export declare function nativeRoot(projectRoot: string): string
export declare function isGitSegment(segment: string): boolean
export declare function relativeTo(roots: string[], p: string): string | null
export declare function relativeText(roots: string[], text: string, homes?: string[]): string
export declare function safeSessionUrl(value: unknown, options?: { allowCustomSchemes?: boolean }): string | null
export declare function expandSessionUrlTemplate(template: string, values: { sessionId: string; cwd?: string }, options?: { allowCustomSchemes?: boolean }): string | null
export declare function resolveSessionUrl(options: {
  agentId: string
  sessionId: string
  cwd?: string
  userTemplate?: string | null
  probeServer?: ((info: { agentId: string; sessionId: string; cwd: string }) => Promise<string | null> | string | null) | null
  templates?: Readonly<Record<string, string>>
}): Promise<string | null>
export declare function isAutoMode(mode: { id: string; name?: string | null }): boolean
export declare function formatUiConfigOptions(rawOptions: ConfigOption[] | null | undefined): UiConfigOption[]
export declare function toolCallWords(call: Partial<ToolCall> | null | undefined, options?: { roots?: string[]; homes?: string[] }): ToolCallWords
export declare function plainText(markdown: string | null | undefined): string
export declare function capRunText(text: string, what?: string, options?: { maxBytes?: number }): string
export declare function writeFileAtomic(file: string, text: string, options?: { mode?: number; dirMode?: number }): void

// ── acp-client.mjs ─────────────────────────────────────────────────────────

export type FailureReason =
  | "missing-binary"
  | "spawn-failed"
  | "exited"
  | "blocked-by-os"
  | "closed"
  | "timeout"
  | "needs-sign-in"
  | "rpc-error"
  | "not-ready"
  | "protocol"
  /** The HTTP client only: the local server asks for a password (HTTP 401/403). */
  | "needs-auth"
  /** The HTTP client only: no healthy local server answers. */
  | "not-running"

export interface Failure {
  ok: false
  reason: FailureReason
  message: string
  code?: number | null
  signal?: string | null
  data?: unknown
  authMethods?: AuthMethod[]
  status?: number
  recovery?: Recovery
}

export interface AuthMethod {
  id: string
  name?: string
  description?: string | null
}

export interface ToolCall {
  id: string
  title?: string
  kind?: string
  status?: string
  locations?: Array<{ path: string; line?: number }>
  diffs?: Array<{ path: string; oldText: string | null; newText: string }>
  rawPaths?: string[]
  pathless?: true
  text?: string
  command?: string
}

export type AgentEvent =
  | { kind: "message"; sessionId: string; text: string }
  | { kind: "thought"; sessionId: string; text: string }
  | { kind: "tool-call"; sessionId: string; toolCall: ToolCall }
  | { kind: "tool-update"; sessionId: string; toolCall: ToolCall }
  | { kind: "plan"; sessionId: string; entries: Array<{ content: string; priority: string | null; status: string | null }> }
  | { kind: "mode"; sessionId: string; modeId: string }
  | { kind: "config-options"; sessionId: string; configOptions: ConfigOption[] }
  | { kind: "session-info"; sessionId: string; sessionUrl: string | null; title: string | null }
  /** The local server refused something the turn waits on (a permission answer); HTTP transport only. */
  | { kind: "error"; sessionId: string; requestId?: string; message: string }
  | { kind: "other"; sessionId: string; type: string; raw: unknown }

export interface PermissionOption {
  optionId: string
  name: string
  kind: string
}

export interface PermissionRequest {
  sessionId: string
  toolCall: ToolCall
  options: PermissionOption[]
}

export type PermissionAnswer = string | { optionId: string } | { cancelled: true } | null

export interface AgentInfo {
  agentInfo: { name?: string; title?: string; version?: string | null } | null
  agentCapabilities: { mcpCapabilities?: { http?: boolean; sse?: boolean }; [key: string]: unknown }
  authMethods: AuthMethod[]
}

export interface SessionModes {
  currentModeId: string
  availableModes: Array<{ id: string; name: string; description: string | null }>
}

export interface McpServer {
  type: "http" | "sse"
  name: string
  url: string
  headers: Array<{ name: string; value: string }>
}

export interface ClientInfo {
  name: string
  title?: string
  version?: string
}

export interface ClientHandlers {
  onEvent?: (event: AgentEvent) => void
  onPermission?: (request: PermissionRequest) => PermissionAnswer | Promise<PermissionAnswer>
  onExit?: (exit: { code: number | null; signal: string | null }) => void
}

/** The contract both clients answer; runs.mjs drives either one. */
export interface AgentClient {
  readonly transport: "acp" | "http"
  start(): Promise<({ ok: true } & AgentInfo) | Failure>
  /** `groupId` and `title` are read by the HTTP transport only (a section of the app's sidebar, the session's title). */
  newSession(options?: { cwd?: string; mcpServers?: McpServer[]; groupId?: string | null; title?: string | null }): Promise<{ ok: true; sessionId: string; sessionUrl: string | null; configOptions: ConfigOption[]; modes: SessionModes | null; grouped?: boolean } | Failure>
  prompt(sessionId: string, prompt: string | Array<{ type: "text"; text: string }>, options?: { timeoutMs?: number }): Promise<{ ok: true; stopReason: string } | Failure>
  promptOpen(sessionId: string): boolean
  cancel(sessionId: string): boolean
  setMode(sessionId: string, modeId: string): Promise<{ ok: true } | Failure>
  setConfigOption(sessionId: string, configId: string, value: string | boolean, options?: { type?: "boolean" | "select" }): Promise<{ ok: true; configOptions: ConfigOption[] } | Failure>
  setModel(sessionId: string, modelId: string): Promise<{ ok: true } | Failure>
  close(options?: { immediate?: boolean }): Promise<void>
  readonly pid: number | null
  readonly alive: boolean
  readonly running: boolean
  readonly state: string
  readonly info: AgentInfo | null
  readonly exited: Promise<{ code: number | null; signal: string | null }>
  noiseTail(count?: number): string
}

export interface AcpClientOptions extends ClientHandlers {
  command: string
  args?: string[]
  cwd?: string
  env?: Env
  timeouts?: { initialize?: number; sessionNew?: number; setMode?: number; prompt?: number }
  graceMs?: number
  maxLineChars?: number
  clientInfo?: ClientInfo
}

export declare const PROTOCOL_VERSION: 1
export declare const AUTH_REQUIRED: -32000
export declare function createAcpClient(options: AcpClientOptions): AgentClient & { readonly transport: "acp" }
export declare function extractSessionUrl(payload: unknown): string | null
export declare function normalizeConfigOptions(rawOptions: unknown, rawModels?: unknown): ConfigOption[]
export declare function rawPathsOf(input: unknown): { paths: string[]; overflow: boolean }
export declare function normalizeToolCall(raw: unknown): ToolCall
export declare function normalizeUpdate(params: unknown): AgentEvent

// ── http-client.mjs ────────────────────────────────────────────────────────

export type ServerState = "healthy" | "needs-auth" | "not-running"

export type ServerTarget = string | { baseUrl?: string | null; socketPath?: string | null }

export interface ServerProbe {
  baseUrl: string | null
  socketPath: string | null
  /** Present when turns should be delivered via the daemon's `POST /deliver` socket instead of `POST /session/:id/message`. */
  deliverSocketPath?: string | null
  state: ServerState
  status: number
  version: string | null
  message: string | null
  recovery?: Recovery | null
  /** findLocalHttpServers only: the process that listens, when lsof can tell. */
  pid?: number | null
  /** findLocalHttpServers only: the origin a browser opens for its sessions (a peer socket's own TCP port). */
  webUrl?: string | null
}

export interface ServerProject {
  path: string
  name: string | null
  detail: null
  hasMeta: boolean
  updatedAt: number
  order?: number
  groups?: Array<{ id: string; name: string }>
}

export interface HttpClientOptions extends ClientHandlers {
  baseUrl?: string | null
  socketPath?: string | null
  deliverSocketPath?: string | null
  webUrl?: string | null
  command?: string | null
  env?: Env
  headers?: Record<string, string> | null
  cwd?: string
  timeouts?: { initialize?: number; sessionNew?: number; prompt?: number }
  clientInfo?: ClientInfo
}

export interface HttpAgentClient extends AgentClient {
  readonly transport: "http"
  readonly baseUrl: string | null
  readonly socketPath: string | null
  readonly deliverSocketPath: string | null
  answerPermission(requestId: string, optionId: string | null): boolean
  sessionUrl(sessionId: string): string | null
}

export declare const SERVER_STATES: readonly ServerState[]
export declare const DEFAULT_SERVER_PORT: number
export declare function loopbackHttpBase(raw: unknown): string | null
export declare function browserOrigin(baseUrl: string): string
export declare function serverHeaders(env?: Env, options?: { command?: string | null }): Record<string, string>
export declare function serverTarget(target: unknown): { baseUrl: string | null; socketPath: string | null } | null
export declare function serverRecovery(state: ServerState, options?: { name?: string }): Recovery | null
export declare function probeLocalHttpServer(target: ServerTarget, options?: { env?: Env; headers?: Record<string, string> | null; command?: string | null; timeoutMs?: number; name?: string }): Promise<ServerProbe>
export declare function probeDaemonDeliverTarget(command: string, options?: { env?: Env; timeoutMs?: number; webUrl?: string | null }): Promise<ServerProbe | null>
export declare function listeningPortsForCommand(commandName: string): Promise<number[]>
export declare function listeningPortsForPid(pid: number): Promise<number[]>
export declare function peerSocketsOf(command: string, options?: { env?: Env }): string[]
export declare function findLocalHttpServers(options?: { command?: string | null; pid?: number | null; explicit?: string | null; env?: Env; ports?: number[]; sockets?: boolean; timeoutMs?: number }): Promise<ServerProbe[]>
export declare function findLocalHttpServer(options?: { command?: string | null; pid?: number | null; explicit?: string | null; env?: Env; ports?: number[]; sockets?: boolean; daemon?: boolean; timeoutMs?: number }): Promise<ServerProbe | null>
export declare function isTempPath(dir: string): boolean
export declare function isUsableProjectDir(dir: unknown, home: string | null | undefined, options?: { allowTemp?: boolean; allowHome?: boolean }): boolean
export declare function parseServerProjects(payload: unknown, options?: { home?: string; allowTemp?: boolean }): ServerProject[]
export declare function readServerProjects(target: ServerTarget, options?: { env?: Env; home?: string; allowTemp?: boolean; timeoutMs?: number }): Promise<{ baseUrl: string | null; socketPath: string | null; items: ServerProject[]; score: number } | null>
export declare function readServerWorkspaces(target: ServerTarget, options?: { env?: Env; timeoutMs?: number }): Promise<string[] | null>
export declare function readServerWorkspaceEntries(target: ServerTarget, options?: { env?: Env; timeoutMs?: number }): Promise<Array<{ path: string; name: string | null }> | null>
export declare function readServerGroups(target: ServerTarget, directory: string, options?: { env?: Env; timeoutMs?: number }): Promise<Array<{ id: string; name: string }> | null>
export declare function discoverServerProjects(target: ServerTarget, options?: { env?: Env; home?: string; allowTemp?: boolean; withGroups?: boolean; limit?: number }): Promise<ServerProject[]>
export declare function serverSessionUrl(baseUrl: string, sessionId: string, directory: string): string | null
export declare function probeServerSession(target: string | (ServerTarget & { webUrl?: string | null }), sessionId: string, cwd: string, options?: { env?: Env; timeoutMs?: number; webUrl?: string | null }): Promise<string | null>
export declare function assignHttpSessionGroup(target: ServerTarget, sessionId: string, directory: string | null | undefined, groupId: string, options?: { env?: Env; headers?: Record<string, string> | null; timeoutMs?: number }): Promise<boolean>
export declare function createHttpAgentClient(options: HttpClientOptions): HttpAgentClient

// ── connections.mjs ────────────────────────────────────────────────────────

export type ConnectionState = "connected" | "off" | "missing" | "adapter"

export interface ConnectionRecord {
  disconnected: string[]
}

/** Where the record lives: a file path, or the app's own storage. */
export type ConnectionStorage = string | { read(): unknown; write(payload: object): void }

export interface ConnectionRow {
  id: string
  name: string
  state: ConnectionState
  command: string
  version: string | null
  needs: { cli: string; package: string } | null
}

export declare const CONNECTION_STATES: readonly ConnectionState[]
export declare function fileConnectionStorage(file: string): { read(): unknown; write(payload: object): void }
export declare function readAgentPreferences(where: ConnectionStorage): { sessionUrls: Record<string, string>; projects: string[] }
export declare function readConnections(where: ConnectionStorage): ConnectionRecord
export declare function writeConnections(where: ConnectionStorage, record?: { disconnected?: string[]; sessionUrls?: Record<string, string> | null; projects?: string[] | null }): ConnectionRecord
export declare function setConnected(where: ConnectionStorage, id: string, connected: boolean): ConnectionRecord
export declare function connectionRow(agent: Partial<DetectedAgent> & { id: string; command: string }, record?: ConnectionRecord, versions?: Map<string, string | null>): ConnectionRow
export declare function connectionRows(detected?: Array<Partial<DetectedAgent> & { id: string; command: string }>, record?: ConnectionRecord, versions?: Map<string, string | null>): ConnectionRow[]

// ── runs.mjs ───────────────────────────────────────────────────────────────

export type RunState = "queued" | "starting" | "working" | "permission" | "done" | "failed" | "stopped" | "needs-sign-in"
export type FinalState = "done" | "failed" | "stopped" | "needs-sign-in"
export type PermissionPolicy = "ask" | "edits" | "all"
export type SessionMode = "new" | "current"
export type RunPhase = "queued" | "starting" | "running_turn" | "waiting_permission" | "saving_checkpoint" | "final"

export type RecoveryKind =
  | "install"
  | "allow-binary"
  | "sign-in"
  | "set-server-password"
  | "start-server"
  | "run-in-terminal"
  | "update"
  | "change-policy"
  | "wait"
  | "retry"

/** One action a person can take after an error: a button label, and a command to copy when there is one. */
export interface Recovery {
  kind: RecoveryKind
  label: string
  command?: string
}

export interface CheckpointFile {
  path: string
  change?: string
  undoable?: boolean
  [key: string]: unknown
}

/** What the run registry asks of a checkpoint; any subset, the rest from NO_CHECKPOINT. */
export interface CheckpointAdapter {
  repoOf(root: string): Promise<{ name: string; branch: string | null } | null>
  takeSnapshot(root: string, options: { timeoutMs?: number }): Promise<{ available: boolean; reason?: string | null; [key: string]: unknown }>
  discardSnapshot(snapshot: unknown): void
  finishCheckpoint(options: { runId: string; before: unknown; limits?: unknown; timeoutMs?: number; reported: string[] }): Promise<{
    available: boolean
    reason?: string | null
    files?: CheckpointFile[]
    added?: number
    removed?: number
    proof?: { lines: object[]; moreLines: number; moreFiles: number } | null
  }>
  pruneCheckpoints(root: string, options: { keep: number }): string[]
  readCheckpoint(runId: string): { projectRoot: string; files: CheckpointFile[]; undoneAt?: number | null; [key: string]: unknown } | null
  undoRun(runId: string, options: { partial?: boolean; projectRoot: string }): Promise<UndoResult>
  undoCheckpointChain(records: Array<{ id: string; record: unknown }>, options: { partial?: boolean; projectRoot: string }): Promise<UndoResult & { undone?: string[] }>
  ignoredPaths(root: string, paths: string[]): Promise<{ ok: boolean; ignored: string[]; git?: boolean }>
}

export interface UndoResult {
  ok: boolean
  reason?: string
  message?: string
  restored: string[]
  skipped?: Array<{ path: string; why?: string }>
  conflicts?: Array<{ path: string; why: string }>
  undone?: string[]
}

export interface FallbackTarget {
  baseUrl?: string | null
  socketPath?: string | null
  deliverSocketPath?: string | null
  webUrl?: string | null
  headers?: Record<string, string> | null
  /** A probe result may be returned as is; "needs-auth" fails the run with set-server-password. */
  state?: ServerState
  message?: string | null
  version?: string | null
}

export type HttpFallback = (info: { agentId: string; agent: DetectedAgent; cwd: string; reason: "blocked-by-os" | "exited"; env: Env }) => Promise<FallbackTarget | null> | FallbackTarget | null

export interface AgentTableRow {
  id: string
  name?: string
  command: string
  args?: string[]
  installed?: boolean
  package?: string
  adapter?: AdapterInfo | null
}

export interface AgentRunsOptions {
  agents?: AgentTableRow[] | null
  env?: Env
  extraDirs?: string[]
  maxConcurrent?: number
  idleMs?: number
  maxDurationMs?: number
  silenceMs?: number
  stopGraceMs?: number
  killGraceMs?: number
  keepFinished?: number
  keepCheckpoints?: number
  snapshotTimeoutMs?: number
  checkpointLimits?: unknown
  clientTimeouts?: { initialize?: number; sessionNew?: number; setMode?: number; prompt?: number }
  textLimit?: number
  maxQueuedPerRoot?: number
  maxQueued?: number
  maxWarm?: number
  probeTimeoutMs?: number
  resolveSessionUrl?: ((info: { agentId: string; sessionId: string; cwd: string; agentPid: number | null }) => Promise<string | null> | string | null) | null
  assignSessionGroup?: ((info: { agentId: string; sessionId: string; cwd: string; groupId: string; agentPid: number | null }) => Promise<boolean> | boolean | void) | null
  onConfigOptions?: ((agentId: string, configOptions: ConfigOption[]) => void) | null
  checkpoint?: Partial<CheckpointAdapter> | null
  httpFallback?: HttpFallback | false | null
  onBlocked?: ((info: { agentId: string; command: string; path: string | null; reason: "blocked-by-os"; message: string | null }) => void) | null
  appName?: string
  clientInfo?: ClientInfo | null
}

export interface RunStartOptions {
  projectRoot: string
  workspaceRoot?: string | null
  agentId: string
  prompt: string
  changeId?: string | null
  app?: string | null
  mcpServers?: McpServer[]
  permission?: PermissionPolicy
  mcpPrompt?: string | null
  resume?: { sessionId: string; runId: string; prompt: string } | null
  continueSession?: boolean
  configOptions?: Record<string, string | boolean> | null
  /** A section of the agent app's sidebar for the run's session (local server transport only). */
  groupId?: string | null
  /** The session's title in the agent app (local server transport only). */
  title?: string | null
}

export interface RunView {
  id: string
  projectRoot: string
  workspaceRoot: string
  checkpointRoot: string
  agentId: string
  agentName: string
  changeId: string | null
  app: string | null
  policy: PermissionPolicy
  state: RunState
  message: string | null
  detail: string | null
  /** Set on every failed, needs-sign-in and stopped run; null otherwise. */
  recovery: Recovery | null
  transport: "acp" | "http"
  /** Why the run went to the agent's local server instead of its CLI; null when it did not. */
  fallback: "blocked-by-os" | "exited" | null
  stopReason: string | null
  text: string
  lastWords: string
  thought: string
  toolCalls: ToolCall[]
  plan: Array<{ content: string; priority: string | null; status: string | null }> | null
  mode: string | null
  repo: { name: string; branch: string | null } | null
  lines: { added: number; removed: number } | null
  proof: { lines: object[]; moreLines: number; moreFiles: number } | null
  mcp: boolean
  permissions: Array<{ requestId: string; toolCall: ToolCall; options: PermissionOption[] }>
  permissionLog: Array<{ toolCallId: string | null; kind: string | null; title: string | null; answer: string }>
  authMethods: AuthMethod[] | null
  filesTouched: Array<{ path: string; change?: string }> | null
  filesSource: "agent" | "checkpoint" | null
  checkpoint: { status: string; reason: string | null; files: CheckpointFile[] | null; restored?: string[] }
  sessionId: string | null
  sessionUrl: string | null
  configOptions: Record<string, string | boolean>
  resumed: boolean
  agentPid: number | null
  stopping: boolean
  createdAt: number
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
}

export type ProbeAnswer =
  | { ok: true; agentInfo: AgentInfo["agentInfo"]; configOptions?: ConfigOption[]; transport?: "http"; fallback?: "blocked-by-os" | "exited" }
  | { ok: false; reason: string; message: string; recovery: Recovery | null; detail?: string; fallback?: "blocked-by-os" | "exited" }

export interface AgentRuns {
  start(options: RunStartOptions): string
  stop(runId: string): boolean
  answerPermission(runId: string, requestId: string, optionId: string | null): boolean
  undo(runId: string, options?: { partial?: boolean; projectRoot?: string | null }): Promise<UndoResult>
  undoChain(runIds: string[], options?: { partial?: boolean; projectRoot?: string | null }): Promise<UndoResult & { undone?: string[] }>
  get(runId: string): RunView | null
  list(options?: { projectRoot?: string }): RunView[]
  subscribe(listener: (view: RunView) => void): () => boolean
  agents(): DetectedAgent[]
  probe(agentId: string, options?: { timeoutMs?: number }): Promise<ProbeAnswer>
  probeOptions(agentId: string, options?: { timeoutMs?: number; onProbed?: ((info: { agentId: string; pid: number }) => unknown) | null }): Promise<ProbeAnswer>
  pids(): number[]
  close(options?: { immediate?: boolean }): Promise<void>
}

/** start()'s refusal when too many runs wait. */
export interface QueueFullError extends Error {
  code: "queue-full"
  next: string
  recovery: Recovery
}

export declare const FINAL_STATES: readonly FinalState[]
export declare const PERMISSION_POLICIES: readonly PermissionPolicy[]
export declare const SESSION_MODES: readonly SessionMode[]
export declare const RUN_TRANSITIONS: Readonly<Record<RunPhase, readonly RunPhase[]>>
export declare const NO_CHECKPOINT: Readonly<CheckpointAdapter>
export declare function rootsOverlap(a: string, b: string): boolean
export declare function listAgents(options?: { agents?: AgentTableRow[] | null; env?: Env; extraDirs?: string[] }): DetectedAgent[]
export declare function failureSentence(failure: { reason?: string; message?: string } | null | undefined, agent: { name?: string; command?: string } | null | undefined, stage?: "turn" | "start" | "check", options?: { timeoutMs?: number | null; appName?: string }): string
export declare function recoveryFor(failure: { reason?: string } | null | undefined, agent: Partial<DetectedAgent> & { package?: string; cli?: string } | null | undefined, stage?: "turn" | "start" | "check", options?: { localServer?: boolean }): Recovery
export declare function isInsideRoot(root: string, file: string): boolean
export declare function cleanConfigMap(raw: unknown, options?: { strict?: boolean }): Record<string, string | boolean>
export declare function createAgentRuns(options?: AgentRunsOptions): AgentRuns
