// Shared panel <-> worker protocol contract.
export type WorkspaceHostKind = 'local' | 'environment' | 'ssh' | 'wsl'
export type RemoteTransportKind = 'local' | 'ssh' | 'lan-relay' | 'terminal-relay' | 'wsl'
export type BackendErrorCode =
  | 'evolve_missing'
  | 'node_missing'
  | 'cli_outdated'
  | 'ssh_failed'
  | 'host_unreachable'
  | 'workspace_missing'
  | 'workspace_uninitialized'
  | 'unknown'

export interface WorkspaceSnapshot {
  workspaceId: string | null
  kind?: 'worktree' | 'folder' | null
  project?: string | null
  name: string | null
  branch: string | null
  path: string | null
  hostId: string | null
  hostKind?: WorkspaceHostKind | null
  hostName?: string | null
  environmentId?: string | null
  remoteEndpointHost?: string | null
  remoteReason: string | null
}

export type PanelBindingMode = 'main' | 'window' | 'workspace'

export interface PanelBindingState {
  mode: PanelBindingMode
  windowKey?: string | null
  windowTitle?: string | null
  workspaceId?: string | null
  workspaceLabel?: string | null
  autoBound?: boolean
}

export interface OrcaWindowOption {
  windowKey: string
  kind: string
  title: string
  focused: boolean
  live: boolean
  workspaceKey: string | null
  hostId: string | null
  workspaceId: string | null
  workspaceLabel: string | null
}

export interface PanelWorkspaceOption {
  workspaceId: string
  name: string
  project?: string | null
  branch?: string | null
  path: string
  hostId?: string | null
  kind?: 'worktree' | 'folder' | null
}

export interface PanelBindingOptionsResponse {
  binding: PanelBindingState
  multiWindowSupported: boolean
  windows: OrcaWindowOption[]
  workspaces: PanelWorkspaceOption[]
}

export interface SetPanelBindingInput {
  mode: PanelBindingMode
  windowKey?: string | null
  workspaceId?: string | null
}

export interface ReportPanelVisibilityInput {
  visible: boolean
  focused?: boolean
  userAction?: boolean
}

export interface ReportPanelVisibilityResponse {
  binding: PanelBindingState
  switched: boolean
  windowCount: number
}

export interface BackendStatus {
  state: 'connected' | 'disconnected' | 'error'
  version: string | null
  apiVersion: number | null
  capabilities: string[]
  transport?: RemoteTransportKind | null
  workspace: WorkspaceSnapshot
  binding?: PanelBindingState
  windowCount?: number
  error: string | null
  errorCode?: BackendErrorCode | null
  errorCached?: boolean
  errorCachedAt?: number | null
  remoteBin?: string | null
}

export interface PanelBootstrapSnapshot {
  overview?: unknown
  triage?: unknown
  wikiChanges?: unknown
  kb?: unknown
  sessions?: unknown
  telemetry?: unknown
  exporters?: unknown
  codeOverview?: unknown
  doctor?: unknown
}

export interface PanelBootstrapFreshFlags {
  overview?: boolean
  triage?: boolean
  kb?: boolean
  sessions?: boolean
  telemetry?: boolean
  codegraph?: boolean
  doctor?: boolean
}

export interface PanelBootstrapPayload {
  status: BackendStatus
  snapshot: PanelBootstrapSnapshot
  fresh: PanelBootstrapFreshFlags
}

export interface PanelProxyRequest {
  method: 'GET' | 'POST'
  path: string
  query?: Record<string, string | number | boolean | string[] | undefined>
  body?: Record<string, unknown>
  bypassCache?: boolean
}

// The first piece travels with the original reply. Continuations never replay the request.
export interface PanelTransfer {
  transfer: string
  json: string
  length: number
  status?: never
  data?: never
}

export interface PanelProxyResponse {
  status: number
  data: unknown
}

export type PanelCliAction =
  | { action: 'harvest-pending'; timeoutMs?: number; batchCompare?: boolean }
  | { action: 'harvest-session'; sessionId: string; timeoutMs?: number; batchCompare?: boolean }
  | {
      action: 'kb-config'
      scope?: 'project' | 'global'
      baseUrl?: string
      model?: string
      apiKey?: string
      reasoningEffort?: string
      temperature?: number
      maxTokens?: number
      topP?: number
      timeoutMs?: number
      batchCompare?: boolean
      clearModel?: boolean
    }
  | { action: 'kb-doctor-llm' }
  | {
      action: 'kb-consolidate'
      scope?: 'project' | 'global'
      mode?: 'auto' | 'extractive' | 'llm'
      dryRun?: boolean
      forceFold?: boolean
      minCluster?: number
      maxFuzzyParents?: number
    }
  | { action: 'kb-topics'; scope?: 'local' | 'project' | 'global'; force?: boolean }
  | { action: 'skill-status'; force?: boolean }
  | { action: 'skill-link-status'; force?: boolean }
  | { action: 'skill-link-apply' }
  | { action: 'skill-update'; scope?: 'project' | 'user'; force?: boolean }
  | { action: 'skill-validate'; force?: boolean }
  | { action: 'skill-learnings'; entry: string; force?: boolean }

export interface PanelActionResult {
  ok: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  cached?: boolean
}

export interface PanelCommandPayload {
  command: 'quick-search' | 'focus-triage' | 'refresh' | 'open-kb'
  id?: string
  scope?: string
}

export interface TaskResultSummary {
  kind: 'harvest-pending' | 'harvest-session' | 'kb-consolidate'
  processed?: number
  total?: number
  candidates?: number
  errors?: number
  alreadyRunning?: boolean
  skipped?: boolean
  sessionId?: string
  dryRun?: boolean
  mode?: string
  fuzzyCreated?: number
  fuzzyUpdated?: number
  foldedMembers?: number
  demotedToWarm?: number
  skippedConflicts?: number
}

export interface TaskSnapshot {
  id: string
  kind: 'cli' | 'http'
  action: string
  command: string
  cwd: string
  pid?: number
  context?: string
  status: 'running' | 'ok' | 'error' | 'cancelled'
  startedAt: number
  finishedAt?: number
  exitCode?: number | null
  cached?: boolean
  error?: string
  result?: TaskResultSummary
  logs: string[]
  cancellable: boolean
}

export interface ExternalLockSnapshot {
  id: 'closeout-worker' | 'memory-hook-worker'
  file: string
  pid: number | null
  alive: boolean
  startedAt: number
}

export interface ModelContextSummary {
  model?: string
  baseUrl?: string
  reasoningEffort?: string
  timeoutMs?: number
  batchCompare?: boolean
}

export interface PanelTasksSnapshot {
  tasks: TaskSnapshot[]
  externalLocks: ExternalLockSnapshot[]
  modelContext?: ModelContextSummary | null
}

export interface OrcaInstalledAgent {
  id: string
  name: string
  default: boolean
}

export interface OrcaAgentEffortOption {
  value: string
  label: string
}

export interface OrcaAgentModelOption {
  id: string
  label: string
  provider?: string
  role?: string
  launchModel?: string
  targetModel?: string
  targetThinking?: string
  isDefault?: boolean
  efforts?: OrcaAgentEffortOption[]
}

export interface OrcaAgentLaunchModelPref {
  model: string
  effort?: string
  label?: string
  launchModel?: string
}

export interface OrcaAgentLaunchPref {
  version?: number
  agent?: string
  model?: string
  effort?: string
  surface?: 'auto' | 'chat' | 'terminal'
  focus?: boolean
  modelByAgent?: Record<string, OrcaAgentLaunchModelPref>
  updatedAt?: number
}

export interface OrcaAgentsListResponse {
  available: boolean
  agents: OrcaInstalledAgent[]
  reason?: string
}

export interface OrcaAgentModelsResponse {
  available: boolean
  agent: string
  models: OrcaAgentModelOption[]
  reason?: string
}

export interface LaunchOrcaAgentInput {
  agent: string
  prompt: string
  model?: string
  effort?: string
  surface?: 'auto' | 'chat' | 'terminal'
  focus?: boolean
}

export interface LaunchOrcaAgentResponse {
  launched: boolean
  agent: string
  surface?: string
  sessionId?: string
  detail?: string
  error?: string
}

export interface WorkspaceTerminalSession {
  terminalHandle: string
  paneKey?: string
  title: string
  agent?: string
  agentKind?: 'chat' | 'terminal'
  state?: string
  orcaSessionId?: string
  lastAssistantMessage?: string
  updatedAt?: number
  preview?: string
  connected?: boolean
}

export interface OmpBridgeMessage {
  role: 'user' | 'assistant' | 'toolResult'
  text: string
  timestamp?: number
  images?: Array<{ id: string; mime: string }>
  richId?: string
  richTruncated?: true
  truncated?: true
  /** Explicit visible assistant thinking; only available in selected detail. */
  thinking?: string[]
  thinkingTruncated?: true
}

export interface OmpBridgeSession {
  provider?: 'omp' | 'pi'
  bridgeId: string
  sessionId: string
  agentId: string
  agentName: string
  terminalHandle?: string | null
  parentAgentId?: string | null
  parentSessionId?: string | null
  parentBridgeId?: string | null
  canSend: boolean
  kind: 'main' | 'sub'
  state: 'running' | 'idle' | 'parked' | 'blocked' | 'waiting'
  currentTool?: string
  updatedAt: number
  messages: OmpBridgeMessage[]
}

export interface AgyInstall {
  installed: boolean
  needsUpdate?: boolean
  error?: 'config' | 'conflict' | 'workspace'
}

export interface AgySession {
  sessionId: string
  parentSessionId?: string
  terminalHandle?: string
  kind: 'main' | 'sub' | 'unknown'
  state: OmpBridgeSession['state']
  currentTool?: string
  updatedAt: number
  messages: Array<{ role: 'user' | 'assistant'; text: string; timestamp?: number; truncated?: true }>
}

export type OmpTarget = Pick<OmpBridgeSession, 'bridgeId' | 'sessionId' | 'agentId' | 'provider'>
export type TerminalScope = { workspaceId: string; path: string }
export type RemoteIntegrationTarget = 'omp' | 'pi' | 'agy'
export type RemoteIntegrationRequest =
  | { action: 'install' | 'uninstall'; target: RemoteIntegrationTarget }
  | { action: 'sessions'; target: 'omp'; selected?: OmpTarget }
  | { action: 'sessions'; target: 'agy'; selected?: string }
  | { action: 'queue'; target: OmpTarget; text: string }
  | { action: 'receipt'; target: OmpTarget; requestId: string }
  | { action: 'asset'; input: ReadRichAssetInput }

export type RemoteIntegrationResponse =
  | OmpBridgeInstallResponse
  | AgyInstall
  | { supported: true; sessions: OmpBridgeSession[]; install?: OmpBridgeInstallResponse; piInstall?: OmpBridgeInstallResponse }
  | { sessions: AgySession[]; install?: AgyInstall }
  | OmpBridgeSendResponse
  | { found: boolean; pending?: boolean; accepted?: boolean; error?: string }
  | ReadRichAssetResponse

export interface ReadRichAssetInput {
  scope: TerminalScope
  source: { kind: 'file'; path: string; basePath?: string } | { kind: 'omp'; target: OmpTarget; id: string }
  /** Raw byte offset. Request successive chunks using the number of bytes received. */
  offset?: number
  /** Omit on the initial read. Echo the returned revision on continuation. */
  revision?: string
  preview?: boolean
}

export type ReadRichAssetResponse =
  | { ok: true; mime: string; data: string; total: number; revision: string }
  | { ok: false; reason: 'large' | 'unavailable' | 'changed' | 'unsupported' }

export interface WorkspaceTerminalsResponse {
  available: boolean
  stale?: boolean
  terminals: WorkspaceTerminalSession[]
  agentListUnavailable?: boolean
  reason?: string
}

export interface AgentConversationResponse {
  available: boolean
  sessionId: string
  entries: Array<{ role: 'assistant'; text: string; images?: Array<{ src: string; mime: string }>; truncated?: true }>
  reason?: string
}

export interface OmpBridgeInstallResponse {
  installed: boolean
  alreadyInstalled?: boolean
  needsUpdate?: boolean
  updated?: boolean
  error?: string
}

export interface OmpBridgeSendResponse {
  queued: boolean
  accepted?: boolean
  pending?: boolean
  requestId?: string
  error?: string
}

export interface FocusTerminalResponse {
  focused: boolean
  terminalHandle: string
  error?: string
}

export interface SendAgentMessageInput {
  scope: TerminalScope
  sessionId: string
  text: string
  now?: boolean
}

export interface SendAgentMessageResponse {
  accepted: boolean
  requestId?: string
  error?: string
}

export type TranslateTextInput =
  | { targetLang: string; text: string; title?: string; terminal?: never }
  | { targetLang: 'zh-CN' | 'en'; terminal: {
      scope: TerminalScope
      sessionId: string
      /** The zero-based position is the ID, even when only cache misses go to the model. */
      items: Array<{ part: 'body' | 'thinking'; text: string }>
    } }

export interface TranslateTextResponse {
  translated: boolean
  text?: string
  items?: Array<{ id: number; text: string }>
  targetLang: string
  model?: string
  cached?: boolean
  error?: string
}

export interface SessionArtifactRef {
  id: string
  path: string
  runId?: string
  label?: string
}

export interface OpenMarkdownPreviewInput {
  id?: string
  title: string
  meta?: string
  text: string
  rawMode?: boolean
  storage?: 'wiki' | 'memory' | ''
  kbId?: string
  kbScope?: string
  sourcePath?: string
  sessionId?: string
  runId?: string
  artifactPath?: string
  artifactMap?: SessionArtifactRef[]
}

export interface OpenMarkdownPreviewResponse {
  opened: boolean
  fallback?: boolean
  path?: string
  reason?: string
}

export interface FocusKbInput {
  id: string
  scope?: string
  workspacePath?: string
  workspaceId?: string
}

export interface ReadRunFileInput {
  sessionId: string
  runId: string
  relativePath: string
}

export interface ReadRunFileResponse {
  found: boolean
  content?: string
  path?: string
  filePath?: string
  sizeBytes?: number
  sha256?: string
  truncated?: boolean
  error?: string
}

export interface WorkflowExecuteRunRef {
  runId: string
  stepId?: string
  planRunId?: string
  status?: string
  startedAt?: string
}

export interface WorkflowExecutionProgressInput {
  sessionId: string
  planRunId?: string
  planRunIds?: string[]
  executeRunId?: string
  executeRunIds?: string[]
  executeRuns?: WorkflowExecuteRunRef[]
  executeRunStatus?: string
  executeStartedAt?: string
}

export interface WorkflowTaskProgressItem {
  id: string
  title: string
  waveId: string
  phase?: string
  status: 'completed' | 'active' | 'blocked' | 'failed' | 'pending'
  source: 'task-results' | 'execution' | 'progress' | 'evidence-summary' | 'worktree-diff' | 'frontier' | 'plan'
  dependsOn: string[]
  files: string[]
  matchedFiles?: string[]
  summaryPath?: string
  completedInRunId?: string
  worktreeName?: string
  worktreeBranch?: string
  verification?: string
}

export interface WorkflowWaveProgressItem {
  id: string
  order: number
  name: string
  phase?: string
  status: 'completed' | 'running' | 'blocked' | 'pending'
  dependsOnWaves: string[]
  completedCount: number
  totalCount: number
  tasks: WorkflowTaskProgressItem[]
}

export interface WorkflowPhaseProgressItem {
  phase: string
  status: 'completed' | 'partial' | 'running' | 'blocked' | 'pending'
  completedCount: number
  totalCount: number
  waveCount: number
}

export interface WorkflowRunProgressSummary {
  runId: string
  executionStatus?: 'completed' | 'partial' | 'blocked'
  completedTaskIds: string[]
  cumulativeCompleted: number
  totalTasks: number
}

export interface WorkflowWorktreeActivity {
  path: string
  name: string
  branch: string | null
  isCurrent: boolean
  dirtyCount: number
  recentCommitCount: number
  matchedTasks: string[]
  evidenceTasks: string[]
  matchedFiles: string[]
  mentionedInPlan: boolean
}

export interface WorkflowPlanProgressGroup {
  planRunId: string
  executeRunId: string | null
  stepIds: string[]
  executionStatus?: 'completed' | 'partial' | 'blocked' | 'running' | 'pending'
  totalTasks: number
  completedTasks: number
  activeWaveId: string | null
  waves: WorkflowWaveProgressItem[]
  phases?: WorkflowPhaseProgressItem[]
  runs?: WorkflowRunProgressSummary[]
  worktrees: WorkflowWorktreeActivity[]
}

export interface WorkflowExecutionProgressResponse {
  available: boolean
  sessionId: string
  planRunId: string | null
  executeRunId: string | null
  executionStatus?: 'completed' | 'partial' | 'blocked' | 'running' | 'pending'
  totalTasks: number
  completedTasks: number
  activeWaveId: string | null
  waves: WorkflowWaveProgressItem[]
  phases?: WorkflowPhaseProgressItem[]
  runs?: WorkflowRunProgressSummary[]
  groups?: WorkflowPlanProgressGroup[]
  worktrees: WorkflowWorktreeActivity[]
  scannedAt: number
  reason?: string
}

declare module 'orca' {
  interface PluginRequests {
    'panel.status': { input?: { visible?: boolean; focused?: boolean }; output: BackendStatus }
    'panel.bootstrap': { input?: { tab: string; visible?: boolean; focused?: boolean }; output: PanelBootstrapPayload }
    'panel.getWindowBinding': { input?: { force?: boolean }; output: PanelBindingOptionsResponse }
    'panel.setWindowBinding': { input: SetPanelBindingInput; output: BackendStatus }
    'panel.reportVisibility': { input: ReportPanelVisibilityInput; output: ReportPanelVisibilityResponse }
    'panel.request': { input: PanelProxyRequest; output: PanelProxyResponse | PanelTransfer }
    'panel.kbItemsBatch': {
      input: { ids: string[]; bypassCache?: boolean }
      output: { items: Record<string, { ok: boolean; status: number; data?: unknown; error?: string }> } | PanelTransfer
    }
    'panel.readChunk': { input: { transfer: string; offset: number }; output: { json: string; offset: number } }
    'panel.runAction': { input: PanelCliAction; output: PanelActionResult | PanelTransfer }
    'panel.startAction': { input: PanelCliAction; output: { taskId: string; started: boolean } }
    'panel.tasks': { output: PanelTasksSnapshot }
    'panel.cancelTask': { input: { taskId: string }; output: { cancelled: boolean } }
    'panel.clearTasks': { output: { ok: true } }
    'panel.reconnect': { input?: { root?: string }; output: BackendStatus }
    'panel.openFile': { input: { path: string; workspaceId?: string; workspacePath?: string; basePath?: string }; output: { opened: boolean; reason?: string } }
    'panel.openMarkdownPreview': { input: OpenMarkdownPreviewInput; output: OpenMarkdownPreviewResponse }
    'panel.previewHeartbeat': { input: { path: string; workspacePath?: string }; output: { ok: boolean } }
    'panel.cleanupPreview': { input: { path: string; workspacePath?: string }; output: { removed: boolean } }
    'panel.focusKb': { input: FocusKbInput; output: { ok: boolean } }
    'panel.listOrcaAgents': { input?: { force?: boolean }; output: OrcaAgentsListResponse }
    'panel.listOrcaAgentModels': { input: { agent: string; force?: boolean }; output: OrcaAgentModelsResponse }
    'panel.launchOrcaAgent': { input: LaunchOrcaAgentInput; output: LaunchOrcaAgentResponse }
    'panel.listWorkspaceTerminals': { input?: { force?: boolean; scope?: TerminalScope }; output: WorkspaceTerminalsResponse | PanelTransfer }
    'panel.readAgentConversation': { input: { scope: TerminalScope; sessionId: string }; output: AgentConversationResponse }
    'panel.sendAgentMessage': { input: SendAgentMessageInput; output: SendAgentMessageResponse }
    'panel.readRichAsset': { input: ReadRichAssetInput; output: ReadRichAssetResponse }
    'panel.listAgySessions': {
      input: { scope: TerminalScope; selected?: string }
      output: { sessions: AgySession[]; install?: AgyInstall } | PanelTransfer
    }
    'panel.configureAgyHooks': { input: { scope: TerminalScope; enable: boolean }; output: AgyInstall }
    'panel.listOmpSessions': {
      input: { scope: TerminalScope; selected?: OmpTarget }
      output: { supported: boolean; reason?: 'workspace' | 'remote'; sessions: OmpBridgeSession[]; install?: OmpBridgeInstallResponse; piInstall?: OmpBridgeInstallResponse } | PanelTransfer
    }
    'panel.queueOmpMessage': { input: OmpTarget & { scope: TerminalScope; text: string }; output: OmpBridgeSendResponse }
    'panel.getOmpMessageReceipt': {
      input: OmpTarget & { scope: TerminalScope; requestId: string }
      output: { found: boolean; pending?: boolean; accepted?: boolean; error?: string }
    }
    'panel.installOmpBridge': { input: { scope: TerminalScope; provider?: 'omp' | 'pi' }; output: OmpBridgeInstallResponse }
    'panel.uninstallOmpBridge': { input: { scope: TerminalScope; provider?: 'omp' | 'pi' }; output: OmpBridgeInstallResponse }
    'panel.focusTerminal': { input: { terminalHandle: string }; output: FocusTerminalResponse }
    'panel.translateText': { input: TranslateTextInput; output: TranslateTextResponse }
    'panel.getAgentLaunchPref': { output: OrcaAgentLaunchPref | null }
    'panel.saveAgentLaunchPref': { input: OrcaAgentLaunchPref; output: { saved: boolean; pref: OrcaAgentLaunchPref } }
    'panel.getWorkflowExecutionProgress': {
      input: WorkflowExecutionProgressInput
      output: WorkflowExecutionProgressResponse | PanelTransfer
    }
    'panel.readRunFile': {
      input: ReadRunFileInput
      output: ReadRunFileResponse | PanelTransfer
    }
  }
  interface PluginPanelEvents {
    'backend.status': BackendStatus
    'panel.event': { event: string; data: unknown }
    'workspace.switched': WorkspaceSnapshot & { binding?: PanelBindingState; windowCount?: number }
    'workspace.agent': { workspaceId: string; paneKey: string; state: string; receivedAt: number }
    'panel.command': PanelCommandPayload
  }
}
