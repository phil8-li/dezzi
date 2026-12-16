/**
 * The local-agent runtime: start, drive, stop and check the coding agents a
 * person already installed (ACP on stdio), or the local HTTP server their
 * app already runs, with no dependency beyond Node.
 *
 * This folder is canonical. It imports nothing outside itself, so an app
 * that embeds it copies these files byte for byte (index.d.ts types them)
 * and never edits its copy: a change lands here first.
 *
 *   module          owns
 *   --------------  -----------------------------------------------------------
 *   catalog.mjs     the seven agents, PATH lookup, optional `--help` identity
 *   env.mjs         where agents are found (AGENT_DIRS, login shell PATH), their env
 *   acp-client.mjs  ACP v1 JSON-RPC client on stdio, `blocked-by-os` detection
 *   http-client.mjs the same contract over an OpenCode-compatible local server,
 *                   its health probe, and project / section discovery
 *   connections.mjs the default-connected record and its rows, pluggable storage
 *   runs.mjs        the run registry: warm agents, policies, probe, fallback,
 *                   pluggable checkpoint, recovery on every error state
 *   helpers.mjs     pure helpers: session links, config options, words, files
 */

export {
  IDENTITY_SIGNS,
  KNOWN_AGENTS,
  checkAgentIdentity,
  detectAgents,
  findAgent,
  helpMatches,
  isBlockedExit,
  isSearchableDir,
  localServerOf,
  readHelp,
  resolveOnPath,
} from "./catalog.mjs"

export { AGENT_DIRS, PRIVATE_ENV, agentEnv, agentEnvironment, loginShellPath, resetLoginShellPath } from "./env.mjs"

export {
  MAX_RUN_BRIEF_BYTES,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  PUBLIC_SESSION_TEMPLATES,
  QUESTION_LINE,
  SAFE_APP_SCHEMES,
  capRunText,
  expandSessionUrlTemplate,
  formatUiConfigOptions,
  isAutoMode,
  isGitSegment,
  isLoopbackHost,
  isLoopbackOrigin,
  nativeRoot,
  plainText,
  relativeText,
  relativeTo,
  resolveSessionUrl,
  safeSessionUrl,
  toolCallWords,
  writeFileAtomic,
} from "./helpers.mjs"

export {
  AUTH_REQUIRED,
  PROTOCOL_VERSION,
  createAcpClient,
  extractSessionUrl,
  normalizeConfigOptions,
  normalizeToolCall,
  normalizeUpdate,
  rawPathsOf,
} from "./acp-client.mjs"

export {
  DEFAULT_SERVER_PORT,
  SERVER_STATES,
  assignHttpSessionGroup,
  browserOrigin,
  createHttpAgentClient,
  discoverServerProjects,
  findLocalHttpServer,
  findLocalHttpServers,
  isTempPath,
  isUsableProjectDir,
  listeningPortsForCommand,
  listeningPortsForPid,
  loopbackHttpBase,
  parseServerProjects,
  peerSocketsOf,
  probeDaemonDeliverTarget,
  probeLocalHttpServer,
  probeServerSession,
  readServerGroups,
  readServerProjects,
  readServerWorkspaceEntries,
  readServerWorkspaces,
  serverHeaders,
  serverRecovery,
  serverSessionUrl,
  serverTarget,
} from "./http-client.mjs"

export {
  CONNECTION_STATES,
  connectionRow,
  connectionRows,
  fileConnectionStorage,
  readAgentPreferences,
  readConnections,
  setConnected,
  writeConnections,
} from "./connections.mjs"

export {
  FINAL_STATES,
  NO_CHECKPOINT,
  PERMISSION_POLICIES,
  RUN_TRANSITIONS,
  SESSION_MODES,
  cleanConfigMap,
  createAgentRuns,
  failureSentence,
  isInsideRoot,
  listAgents,
  recoveryFor,
  rootsOverlap,
} from "./runs.mjs"
