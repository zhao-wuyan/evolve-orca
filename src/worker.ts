import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { BackendStatus, PanelActionResult, PanelCliAction, PanelProxyRequest, WorkspaceSnapshot } from './protocol'

const PANEL_TOKEN_ENV = 'EVOLVE_PANEL_TOKEN'
const STARTUP_TIMEOUT_MS = 15_000
const REQUEST_TIMEOUT_MS = 30_000
const LONG_REQUEST_TIMEOUT_MS = 110_000
const ACTION_TIMEOUT_MS = 110_000
const MAX_ACTION_OUTPUT = 512 * 1024
const SAFE_ID_RE = /^[A-Za-z0-9._:@/-]{1,128}$/
const SAFE_SKILL_ENTRY_RE = /^[A-Za-z0-9._/-]{1,200}SKILL\.md$/
const VALID_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])
const MUTATING_CLI_ACTIONS = new Set(['harvest-pending', 'harvest-session', 'kb-config', 'skill-link-apply'])
const CACHEABLE_CLI_ACTIONS = new Set(['skill-status', 'skill-link-status', 'skill-validate', 'skill-learnings'])
const CLI_CACHE_TTL_MS = 180_000
const CLI_CACHE_MAX_ENTRIES = 40
const STATUS_BAR_ITEM_ID = 'triage-badge'

interface CachedActionEntry {
  fingerprint: string
  cachedAt: number
  result: PanelActionResult
}

const cliActionCache = new Map<string, CachedActionEntry>()
const inFlightCliActions = new Map<string, Promise<PanelActionResult>>()

function statFingerprint(targetPath: string): string {
  try {
    const st = statSync(targetPath)
    return `${st.isDirectory() ? 'd' : 'f'}:${st.size}:${Math.trunc(st.mtimeMs)}`
  } catch {
    return 'none'
  }
}

export function computeActionFingerprint(root: string, input: PanelCliAction): string | null {
  if (!CACHEABLE_CLI_ACTIONS.has(input.action)) return null
  let watchPaths: string[] = []
  if (input.action === 'skill-status') {
    watchPaths = [
      resolve(root, '.evolve', 'install-manifest.json'),
      resolve(root, '.evolve', 'skills'),
      resolve(root, 'AGENTS.md'),
    ]
  } else if (input.action === 'skill-link-status') {
    watchPaths = [
      resolve(root, '.evolve', 'skills'),
      resolve(root, '.evolve', 'agents'),
      resolve(root, '.agents', 'skills'),
      resolve(root, '.claude', 'skills'),
      resolve(root, '.codex', 'skills'),
      resolve(root, '.omp', 'skills'),
    ]
  } else if (input.action === 'skill-validate') {
    watchPaths = [
      resolve(root, '.git', 'HEAD'),
      resolve(root, '.git', 'index'),
      resolve(root, '.evolve', 'skills'),
      resolve(root, '.evolve', 'install-manifest.json'),
    ]
  } else if (input.action === 'skill-learnings') {
    watchPaths = [
      resolve(root, input.entry),
      resolve(root, '.evolve', 'workflow.db'),
      resolve(root, '.evolve', 'workflow.db-wal'),
    ]
  }
  return watchPaths.map(statFingerprint).join('|')
}

export function slimSkillValidateOutput(rawStdout: string): string {
  const trimmed = rawStdout.trim()
  const idx = trimmed.indexOf('{')
  if (idx === -1) return trimmed
  try {
    const parsed = JSON.parse(trimmed.slice(idx)) as {
      total?: number
      passed?: number
      failed?: number
      results?: Array<{
        command?: string
        ok?: boolean
        error?: string
        result?: { working_tree_dirty?: boolean }
      }>
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.results)) {
      return trimmed
    }
    const dirtyCommands: string[] = []
    const failedResults: Array<{ command: string; error: string }> = []
    for (const item of parsed.results) {
      if (item && item.ok === false) {
        failedResults.push({
          command: String(item.command ?? 'unknown'),
          error: String(item.error ?? 'validation failed'),
        })
      }
      if (item && item.result && item.result.working_tree_dirty) {
        dirtyCommands.push(String(item.command ?? 'unknown'))
      }
    }
    return JSON.stringify({
      total: parsed.total ?? parsed.results.length,
      passed: parsed.passed ?? parsed.results.filter((r) => r && r.ok !== false).length,
      failed: parsed.failed ?? failedResults.length,
      dirtyCommands,
      failedResults,
    })
  } catch {
    return trimmed
  }
}

function invalidateSkillCaches(root: string): void {
  const prefix = `${root}|skill-`
  for (const key of cliActionCache.keys()) {
    if (key.startsWith(prefix)) {
      cliActionCache.delete(key)
    }
  }
}

function cacheKeyForAction(root: string, input: PanelCliAction): string {
  const extra = input.action === 'skill-learnings' ? input.entry.trim() : ''
  return `${root}|${input.action}|${extra}`
}

function setCliCache(key: string, entry: CachedActionEntry): void {
  if (cliActionCache.size >= CLI_CACHE_MAX_ENTRIES && !cliActionCache.has(key)) {
    const oldest = cliActionCache.keys().next().value
    if (oldest !== undefined) cliActionCache.delete(oldest)
  }
  cliActionCache.set(key, entry)
}

export interface TriageCountsSnapshot {
  pendingChanges?: number
  openConflicts?: number
  openReminders?: number
  pendingCloseouts?: number
  unharvestedSessions?: number
}

export interface StatusBarPayload {
  id: string
  text: string
  icon: 'layers' | 'bell' | 'warning'
  tone: 'neutral' | 'success' | 'warning'
  tooltip: string
  visible: boolean
}

export type UiLocale = 'zh-CN' | 'en'

export function resolveUiLocale(settingValue?: unknown, fallbackLocale?: string): UiLocale {
  if (settingValue === 'zh-CN' || settingValue === 'zh') return 'zh-CN'
  if (settingValue === 'en' || settingValue === 'en-US') return 'en'
  const candidate = fallbackLocale || process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || 'en'
  return /^zh\b/i.test(candidate) ? 'zh-CN' : 'en'
}

export function formatTriageStatusBar(
  counts: TriageCountsSnapshot | null | undefined,
  connected: boolean,
  workspaceName?: string | null,
  locale: UiLocale = 'zh-CN',
): StatusBarPayload {
  const wsLabel = workspaceName ? ` (${workspaceName})` : ''
  const isZh = locale === 'zh-CN'
  if (!connected) {
    return {
      id: STATUS_BAR_ITEM_ID,
      text: 'Evolve',
      icon: 'layers',
      tone: 'neutral',
      tooltip: isZh ? `Evolve Studio 未连接${wsLabel}` : `Evolve Studio disconnected${wsLabel}`,
      visible: true,
    }
  }
  const pending =
    (counts?.pendingChanges ?? 0) +
    (counts?.openConflicts ?? 0) +
    (counts?.openReminders ?? 0) +
    (counts?.pendingCloseouts ?? 0) +
    (counts?.unharvestedSessions ?? 0)
  if (pending > 0) {
    return {
      id: STATUS_BAR_ITEM_ID,
      text: `Evolve ${pending}`,
      icon: 'bell',
      tone: 'warning',
      tooltip: isZh
        ? `Evolve Studio${wsLabel}：${pending} 项待处理`
        : `Evolve Studio${wsLabel}: ${pending} pending item${pending === 1 ? '' : 's'}`,
      visible: true,
    }
  }
  return {
    id: STATUS_BAR_ITEM_ID,
    text: 'Evolve',
    icon: 'layers',
    tone: 'success',
    tooltip: isZh ? `Evolve Studio${wsLabel}：暂无待处理条目` : `Evolve Studio${wsLabel}: all clear`,
    visible: true,
  }
}

async function getWorkerLocale(orca: OrcaWorkerApi): Promise<UiLocale> {
  try {
    const pref = await orca.settings.get('language')
    return resolveUiLocale(pref)
  } catch {
    return resolveUiLocale(undefined)
  }
}

async function syncStatusBar(
  orca: OrcaWorkerApi,
  overviewData?: { counts?: TriageCountsSnapshot } | null,
): Promise<StatusBarPayload> {
  let counts = overviewData?.counts ?? null
  const connected = Boolean(activeBackend && activeBackend.child.exitCode === null)
  if (connected && !counts && activeBackend) {
    try {
      const res = await fetch(`${activeBackend.url}/api/v1/overview`, {
        headers: { 'X-Evolve-Token': activeBackend.token },
        signal: AbortSignal.timeout(5_000),
      })
      if (res.ok) {
        const parsed = (await res.json()) as { counts?: TriageCountsSnapshot }
        counts = parsed?.counts ?? null
      }
    } catch {
      // Ignore transient overview fetch failure when updating status bar
    }
  }
  const locale = await getWorkerLocale(orca)
  const payload = formatTriageStatusBar(counts, connected, activeWorkspace.name, locale)
  try {
    if (orca.host.has('statusBar.update')) {
      await orca.host.call('statusBar.update', payload)
    }
  } catch {
    // Non-desktop hosts (e.g. orca serve) do not render statusBar items
  }
  return payload
}

interface RunningBackend {
  child: ChildProcess
  url: string
  token: string
  root: string
  version: string | null
  apiVersion: number | null
  capabilities: string[]
  sseAbort: AbortController | null
}

interface WorkspaceRow {
  id: string
  name: string
  path: string
  branch: string | null
  hostId: string | null
}

let activeBackend: RunningBackend | null = null
let startPromise: Promise<RunningBackend> | null = null
let activeWorkspace: WorkspaceSnapshot = emptyWorkspace()

function emptyWorkspace(): WorkspaceSnapshot {
  return {
    workspaceId: null,
    name: null,
    branch: null,
    path: null,
    hostId: null,
    remoteReason: null,
  }
}

export function isUnsupportedRemotePath(hostId: string | null, workspacePath: string | null): string | null {
  if (hostId && hostId !== 'local') {
    return `Current workspace runs on remote host (${hostId}). Install this plugin on that Orca server to connect directly.`
  }
  if (workspacePath && /^(?:\\\\wsl(?:\.localhost|\$)\\|\/\/wsl\.localhost\/)/i.test(workspacePath)) {
    return 'Current workspace is inside WSL. Install this plugin inside the WSL Orca runtime or open a local workspace.'
  }
  return null
}

export function parseCommandSpec(raw: string | undefined | null): { command: string; prefixArgs: string[] } {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return { command: process.platform === 'win32' ? 'evolve.cmd' : 'evolve', prefixArgs: [] }
  }
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) tokens.push(current)
  if (tokens.length === 0) {
    return { command: process.platform === 'win32' ? 'evolve.cmd' : 'evolve', prefixArgs: [] }
  }
  return { command: tokens[0], prefixArgs: tokens.slice(1) }
}

function buildQueryString(query?: Record<string, string | number | boolean | string[] | undefined>): string {
  if (!query) return ''
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== '') qs.append(key, item)
      }
    } else {
      qs.set(key, String(value))
    }
  }
  const encoded = qs.toString()
  return encoded ? `?${encoded}` : ''
}

function invalidParamsError(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = 'invalid_params'
  return err
}

function validateApiPath(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/api/v1/') || path.includes('..') || path.includes('://')) {
    throw invalidParamsError(`Unsupported panel API path: ${String(path)}`)
  }
  return path
}

export function buildCliActionArgs(input: PanelCliAction, root: string): string[] {
  if (!input || typeof input !== 'object') {
    throw invalidParamsError('Invalid action payload')
  }
  if (input.action === 'harvest-pending') {
    return ['kb', 'harvest', 'pending', '--root', root]
  }
  if (input.action === 'harvest-session') {
    const id = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
    if (!id || id.startsWith('-') || !SAFE_ID_RE.test(id)) {
      throw invalidParamsError(`Invalid sessionId: ${String(input.sessionId)}`)
    }
    return ['kb', 'harvest', 'session', id, '--root', root]
  }
  if (input.action === 'kb-config') {
    const scope = input.scope === 'global' ? 'global' : 'project'
    const args = ['kb', 'config', '--scope', scope, '--root', root, '--yes']
    if (input.clearModel === true) {
      args.push('--clear-model')
    }
    if (typeof input.baseUrl === 'string' && input.baseUrl.trim()) {
      const url = input.baseUrl.trim()
      if (!/^https?:\/\/\S+$/i.test(url)) {
        throw invalidParamsError('Invalid baseUrl: must start with http:// or https://')
      }
      args.push('--base-url', url)
    }
    if (typeof input.model === 'string' && input.model.trim()) {
      const model = input.model.trim()
      if (model.startsWith('-') || /[\r\n]/.test(model) || model.length > 200) {
        throw invalidParamsError('Invalid model name')
      }
      args.push('--model', model)
    }
    if (typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim()) {
      const effort = input.reasoningEffort.trim().toLowerCase()
      if (!VALID_REASONING_EFFORTS.has(effort)) {
        throw invalidParamsError(`Invalid reasoningEffort: ${effort}`)
      }
      args.push('--reasoning-effort', effort)
    }
    if (input.temperature !== undefined) {
      if (typeof input.temperature !== 'number' || !Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2) {
        throw invalidParamsError('temperature must be a number between 0 and 2')
      }
      args.push('--temperature', String(input.temperature))
    }
    if (input.maxTokens !== undefined) {
      if (typeof input.maxTokens !== 'number' || !Number.isInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 1_000_000) {
        throw invalidParamsError('maxTokens must be an integer between 1 and 1000000')
      }
      args.push('--max-tokens', String(input.maxTokens))
    }
    if (input.topP !== undefined) {
      if (typeof input.topP !== 'number' || !Number.isFinite(input.topP) || input.topP < 0 || input.topP > 1) {
        throw invalidParamsError('topP must be a number between 0 and 1')
      }
      args.push('--top-p', String(input.topP))
    }
    if (input.timeoutMs !== undefined) {
      if (typeof input.timeoutMs !== 'number' || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 3_600_000) {
        throw invalidParamsError('timeoutMs must be an integer between 1000 and 3600000')
      }
      args.push('--timeout-ms', String(input.timeoutMs))
    }
    return args
  }
  if (input.action === 'kb-doctor-llm') {
    return ['kb', 'doctor', '--llm', '--root', root, '--format', 'json']
  }
  if (input.action === 'skill-status') {
    return ['skill', 'status', '--root', root, '--format', 'json']
  }
  if (input.action === 'skill-link-status') {
    return ['skill', 'link', 'status', '--root', root, '--format', 'json']
  }
  if (input.action === 'skill-link-apply') {
    return ['skill', 'link', 'apply', '--root', root, '--format', 'json']
  }
  if (input.action === 'skill-validate') {
    return ['skill', 'validate', '--all', '--working-tree', '--root', root, '--format', 'json']
  }
  if (input.action === 'skill-learnings') {
    const entry = typeof input.entry === 'string' ? input.entry.trim().replace(/\\/g, '/') : ''
    if (!entry || entry.startsWith('-') || entry.startsWith('/') || entry.includes('..') || !SAFE_SKILL_ENTRY_RE.test(entry)) {
      throw invalidParamsError(`Invalid skill entry path: ${String(input.entry)}`)
    }
    return ['skill', 'learnings', entry, '--root', root, '--format', 'json']
  }
  throw invalidParamsError(`Unsupported action: ${String((input as { action?: unknown }).action)}`)
}

function writeModelApiKeySafely(root: string, scope: 'project' | 'global', rawApiKey: string): void {
  const apiKey = rawApiKey.trim()
  if (!apiKey || /[\r\n]/.test(apiKey)) {
    throw invalidParamsError('Invalid API key format')
  }
  const configPath = scope === 'global'
    ? resolve(homedir(), '.evolve', 'config.json')
    : resolve(root, '.evolve', 'config.json')
  mkdirSync(dirname(configPath), { recursive: true })
  let existing: Record<string, unknown> = {}
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>
      }
    } catch {
      existing = {}
    }
  }
  existing.apiKey = apiKey
  writeFileSync(configPath, `${JSON.stringify(existing, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
}

async function resolveFocusedWorkspace(orca: OrcaWorkerApi): Promise<WorkspaceSnapshot> {
  try {
    const context = await orca.host.call('workspace.readContext', {})
    if (!context) return emptyWorkspace()
    let matched: WorkspaceRow | undefined
    if (context.workspaceId) {
      const listed = await orca.host.call('workspace.list', {})
      matched = listed.workspaces.find((ws) => ws.id === context.workspaceId)
    }
    const wsPath = matched?.path ?? null
    const hostId = matched?.hostId ?? null
    return {
      workspaceId: context.workspaceId ?? null,
      name: matched?.name ?? context.displayName ?? null,
      branch: matched?.branch ?? context.branch ?? null,
      path: wsPath,
      hostId,
      remoteReason: isUnsupportedRemotePath(hostId, wsPath),
    }
  } catch (error) {
    orca.log(`workspace.readContext failed: ${error instanceof Error ? error.message : String(error)}`)
    return emptyWorkspace()
  }
}

async function stopBackend(): Promise<void> {
  const backend = activeBackend
  activeBackend = null
  startPromise = null
  if (!backend) return
  backend.sseAbort?.abort()
  backend.sseAbort = null
  if (!backend.child.killed && backend.child.exitCode === null) {
    try {
      backend.child.kill()
    } catch {
      // ignore termination races
    }
  }
}

function buildStatus(state: BackendStatus['state'], error: string | null = null): BackendStatus {
  return {
    state,
    version: activeBackend?.version ?? null,
    apiVersion: activeBackend?.apiVersion ?? null,
    capabilities: activeBackend?.capabilities ?? [],
    workspace: activeWorkspace,
    error,
  }
}

async function subscribeSse(orca: OrcaWorkerApi, backend: RunningBackend): Promise<void> {
  const controller = new AbortController()
  backend.sseAbort = controller
  try {
    const res = await fetch(`${backend.url}/api/v1/events?token=${encodeURIComponent(backend.token)}`, {
      signal: controller.signal,
    })
    if (!res.ok || !res.body) return
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let eventName = 'message'
    let dataLines: string[] = []

    const flushEvent = () => {
      if (dataLines.length === 0) return
      const raw = dataLines.join('\n')
      dataLines = []
      if (eventName === 'agent' || eventName === 'mutation') {
        let parsed: unknown = raw
        try {
          parsed = JSON.parse(raw)
        } catch {
          // keep raw text
        }
        orca.panels.post('panel.event', { event: eventName, data: parsed })
        if (eventName === 'mutation') {
          void syncStatusBar(orca)
        }
      }
      eventName = 'message'
    }

    while (!controller.signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx = buffer.indexOf('\n')
      while (idx !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '')
        buffer = buffer.slice(idx + 1)
        if (line === '') {
          flushEvent()
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim())
        }
        idx = buffer.indexOf('\n')
      }
    }
  } catch {
    // Expected on abort or backend restart
  }
}

async function spawnBackend(orca: OrcaWorkerApi, root: string): Promise<RunningBackend> {
  const rawBin = await orca.settings.get('evolveBin')
  const { command, prefixArgs } = parseCommandSpec(typeof rawBin === 'string' ? rawBin : '')
  const token = randomBytes(24).toString('hex')
  const args = [...prefixArgs, 'kb', 'ui', '--root', root, '--port', '0', '--format', 'json']
  const isWinBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
  const spawnBin = isWinBatch ? (process.env.ComSpec || 'cmd.exe') : command
  const spawnArgs = isWinBatch ? ['/d', '/s', '/c', command, ...args] : args

  const child = spawn(spawnBin, spawnArgs, {
    cwd: root,
    env: { ...process.env, [PANEL_TOKEN_ENV]: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  const startup = await new Promise<{ url: string; root: string; apiVersion?: number }>((resolveStart, rejectStart) => {
    let stdoutBuf = ''
    let stderrBuf = ''
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // ignore
      }
      rejectStart(new Error(`Timed out starting "${command}" (${STARTUP_TIMEOUT_MS}ms). ${stderrBuf.trim()}`))
    }, STARTUP_TIMEOUT_MS)

    const finishErr = (err: Error) => {
      clearTimeout(timer)
      rejectStart(err)
    }

    child.once('error', (err) => {
      finishErr(new Error(`Failed to launch "${command}": ${err.message}. Install self-evolving-workflow or set "Evolve CLI command" in plugin settings.`))
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8')
    })

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      const trimmed = stdoutBuf.trim()
      if (!trimmed.startsWith('{')) return
      try {
        const parsed = JSON.parse(trimmed) as { url?: string; root?: string; apiVersion?: number }
        if (typeof parsed.url === 'string' && parsed.url) {
          clearTimeout(timer)
          resolveStart({ url: parsed.url, root: parsed.root ?? root, apiVersion: parsed.apiVersion })
        }
      } catch {
        // wait for full JSON payload
      }
    })

    child.once('exit', (code) => {
      finishErr(new Error(`"${command}" exited before ready (code ${code ?? 'null'}). ${stderrBuf.trim()}`))
    })
  })

  const healthRes = await fetch(`${startup.url}/api/v1/health`, {
    headers: { 'X-Evolve-Token': token },
    signal: AbortSignal.timeout(5_000),
  })
  if (!healthRes.ok) {
    try {
      child.kill()
    } catch {
      // ignore
    }
    throw new Error(`Evolve panel health check failed (HTTP ${healthRes.status}). Make sure your installed self-evolving-workflow supports EVOLVE_PANEL_TOKEN.`)
  }
  const health = (await healthRes.json()) as {
    version?: string
    apiVersion?: number
    capabilities?: string[]
  }

  const backend: RunningBackend = {
    child,
    url: startup.url,
    token,
    root: startup.root,
    version: typeof health.version === 'string' ? health.version : null,
    apiVersion: typeof health.apiVersion === 'number' ? health.apiVersion : (startup.apiVersion ?? null),
    capabilities: Array.isArray(health.capabilities) ? health.capabilities : [],
    sseAbort: null,
  }

  child.once('exit', () => {
    if (activeBackend === backend) {
      activeBackend = null
      orca.panels.post('backend.status', buildStatus('disconnected', 'Evolve backend process exited.'))
      void syncStatusBar(orca, null)
    }
  })

  activeBackend = backend
  void subscribeSse(orca, backend)
  void syncStatusBar(orca)
  orca.log(`Evolve panel backend ready (${backend.version ?? 'unknown'}, api v${backend.apiVersion ?? '?'}) for ${backend.root}`)
  return backend
}

async function ensureBackend(orca: OrcaWorkerApi, explicitRoot?: string): Promise<RunningBackend> {
  const targetRoot = explicitRoot ?? activeWorkspace.path
  if (!targetRoot) {
    throw new Error(activeWorkspace.remoteReason ?? 'No active local Orca workspace detected.')
  }
  if (activeBackend && activeBackend.child.exitCode === null) {
    if (activeBackend.root !== targetRoot) {
      await fetch(`${activeBackend.url}/api/v1/workspaces/select`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Evolve-Token': activeBackend.token,
        },
        body: JSON.stringify({ root: targetRoot }),
        signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined)
      activeBackend.root = targetRoot
    }
    return activeBackend
  }
  if (!startPromise) {
    startPromise = spawnBackend(orca, targetRoot).finally(() => {
      startPromise = null
    })
  }
  return startPromise
}

async function proxyHttpRequest(
  orca: OrcaWorkerApi,
  input: PanelProxyRequest,
  signal: AbortSignal,
): Promise<{ status: number; data: unknown }> {
  const path = validateApiPath(input.path)
  const method = input.method === 'POST' ? 'POST' : 'GET'
  const backend = await ensureBackend(orca)
  const qs = buildQueryString(input.query)
  const timeoutMs =
    path === '/api/v1/sessions/host/harvest' ||
    path === '/api/v1/sessions/host/sync' ||
    path === '/api/v1/sessions/managed/turn' ||
    path === '/api/v1/code/rebuild'
      ? LONG_REQUEST_TIMEOUT_MS
      : REQUEST_TIMEOUT_MS
  const res = await fetch(`${backend.url}${path}${qs}`, {
    method,
    headers: {
      'X-Evolve-Token': backend.token,
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(input.body ?? {}) } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  })
  const raw = await res.text()
  let data: unknown = null
  if (raw) {
    try {
      data = JSON.parse(raw)
    } catch {
      data = { raw }
    }
  }
  if (res.ok && method === 'GET' && path === '/api/v1/overview' && data && typeof data === 'object') {
    void syncStatusBar(orca, data as { counts?: TriageCountsSnapshot })
  }
  return { status: res.status, data }
}

async function runEvolveCliAction(
  orca: OrcaWorkerApi,
  input: PanelCliAction,
  signal: AbortSignal,
): Promise<PanelActionResult> {
  if (!activeWorkspace.path) {
    activeWorkspace = await resolveFocusedWorkspace(orca)
  }
  const root = activeWorkspace.path
  if (!root || activeWorkspace.remoteReason) {
    throw new Error(activeWorkspace.remoteReason ?? 'No active local Orca workspace detected.')
  }
  const cliArgs = buildCliActionArgs(input, root)
  const cacheable = CACHEABLE_CLI_ACTIONS.has(input.action)
  const force = Boolean('force' in input && input.force)
  const cacheKey = cacheable ? cacheKeyForAction(root, input) : ''
  const fingerprint = cacheable ? computeActionFingerprint(root, input) : null

  if (cacheable && !force && fingerprint) {
    const hit = cliActionCache.get(cacheKey)
    if (hit && hit.fingerprint === fingerprint && Date.now() - hit.cachedAt < CLI_CACHE_TTL_MS) {
      return { ...hit.result, cached: true }
    }
    const existingFlight = inFlightCliActions.get(cacheKey)
    if (existingFlight) {
      return existingFlight
    }
  }

  const rawBin = await orca.settings.get('evolveBin')
  const { command, prefixArgs } = parseCommandSpec(typeof rawBin === 'string' ? rawBin : '')
  const fullArgs = [...prefixArgs, ...cliArgs]
  const isWinBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
  const spawnBin = isWinBatch ? (process.env.ComSpec || 'cmd.exe') : command
  const spawnArgs = isWinBatch ? ['/d', '/s', '/c', command, ...fullArgs] : fullArgs

  const runPromise = new Promise<PanelActionResult>((resolveRun, rejectRun) => {
    const child = spawn(spawnBin, spawnArgs, {
      cwd: root,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    let finished = false

    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }

    const terminate = () => {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill()
        } catch {
          // ignore
        }
      }
    }

    const onAbort = () => {
      if (finished) return
      finished = true
      cleanup()
      terminate()
      const err = new Error('Action cancelled') as Error & { code?: string }
      err.code = 'cancelled'
      rejectRun(err)
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      cleanup()
      terminate()
      const err = new Error(`Timed out running evolve ${cliArgs.slice(0, 3).join(' ')} (${ACTION_TIMEOUT_MS / 1000}s)`) as Error & { code?: string }
      err.code = 'timeout'
      rejectRun(err)
    }, ACTION_TIMEOUT_MS)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_ACTION_OUTPUT) {
        stdout += chunk.toString('utf8').slice(0, MAX_ACTION_OUTPUT - stdout.length)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_ACTION_OUTPUT) {
        stderr += chunk.toString('utf8').slice(0, MAX_ACTION_OUTPUT - stderr.length)
      }
    })
    child.once('error', (err) => {
      if (finished) return
      finished = true
      cleanup()
      rejectRun(new Error(`Failed to launch "${command}": ${err.message}`))
    })
    child.once('exit', (code) => {
      if (finished) return
      finished = true
      cleanup()
      const trimmedOut = stdout.trim()
      const finalOut = code === 0 && input.action === 'skill-validate'
        ? slimSkillValidateOutput(trimmedOut)
        : trimmedOut
      resolveRun({
        ok: code === 0,
        exitCode: code,
        stdout: finalOut,
        stderr: stderr.trim(),
        cached: false,
      })
    })
  })

  if (cacheable && cacheKey) {
    inFlightCliActions.set(cacheKey, runPromise)
  }

  let result: PanelActionResult
  try {
    result = await runPromise
  } finally {
    if (cacheable && cacheKey) {
      inFlightCliActions.delete(cacheKey)
    }
  }

  if (result.ok && cacheable && fingerprint) {
    setCliCache(cacheKey, {
      fingerprint,
      cachedAt: Date.now(),
      result,
    })
  }

  if (result.ok && input.action === 'skill-link-apply') {
    invalidateSkillCaches(root)
  }

  if (result.ok && input.action === 'kb-config' && typeof input.apiKey === 'string' && input.apiKey.trim()) {
    writeModelApiKeySafely(root, input.scope === 'global' ? 'global' : 'project', input.apiKey)
  }

  if (result.ok && MUTATING_CLI_ACTIONS.has(input.action)) {
    orca.panels.post('panel.event', { event: 'mutation', data: { action: input.action } })
    void syncStatusBar(orca)
  }
  return result
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('panel.status', async () => {
    activeWorkspace = await resolveFocusedWorkspace(orca)
    if (activeWorkspace.remoteReason || !activeWorkspace.path) {
      return buildStatus('disconnected', activeWorkspace.remoteReason)
    }
    try {
      await ensureBackend(orca)
      return buildStatus('connected')
    } catch (error) {
      return buildStatus('error', error instanceof Error ? error.message : String(error))
    }
  })

  orca.panels.handle('panel.reconnect', async (input) => {
    await stopBackend()
    activeWorkspace = await resolveFocusedWorkspace(orca)
    const root = input?.root ?? activeWorkspace.path ?? undefined
    if (activeWorkspace.remoteReason && !input?.root) {
      return buildStatus('disconnected', activeWorkspace.remoteReason)
    }
    if (!root) {
      return buildStatus('disconnected', 'No active local Orca workspace detected.')
    }
    try {
      await ensureBackend(orca, root)
      const status = buildStatus('connected')
      orca.panels.post('backend.status', status)
      return status
    } catch (error) {
      const status = buildStatus('error', error instanceof Error ? error.message : String(error))
      orca.panels.post('backend.status', status)
      return status
    }
  })

  orca.panels.handle('panel.request', async (input, { signal }) => {
    if (!activeWorkspace.path) {
      activeWorkspace = await resolveFocusedWorkspace(orca)
    }
    return proxyHttpRequest(orca, input, signal)
  })

  orca.panels.handle('panel.runAction', async (input, { signal }) => {
    return runEvolveCliAction(orca, input, signal)
  })

  orca.panels.handle('panel.openFile', async ({ path, workspaceId }) => {
    const locale = await getWorkerLocale(orca)
    const isZh = locale === 'zh-CN'
    const targetWorkspaceId = workspaceId ?? activeWorkspace.workspaceId
    if (!targetWorkspaceId) {
      return { opened: false, reason: isZh ? '当前未检测到关联的本地工作区。' : 'No linked local workspace detected.' }
    }
    if (!orca.host.has('editor.open')) {
      return { opened: false, reason: isZh ? '桌面端 Orca 才支持直接打开编辑器标签页。' : 'Opening editor tabs is supported in Orca Desktop only.' }
    }
    try {
      const res = await orca.host.call('editor.open', { workspaceId: targetWorkspaceId, path })
      return { opened: Boolean(res.opened) }
    } catch {
      return {
        opened: false,
        reason: isZh
          ? '当前客户端（如手机/网页端）不支持直接打开编辑器标签页。'
          : 'This client (mobile/browser) does not support opening editor tabs directly.',
      }
    }
  })

  orca.events.on('workspace.changed', async () => {
    const autoFollow = await orca.settings.get('autoFollowWorkspace')
    if (autoFollow === false) return
    const next = await resolveFocusedWorkspace(orca)
    const changed = next.workspaceId !== activeWorkspace.workspaceId || next.path !== activeWorkspace.path
    activeWorkspace = next
    if (!changed) return
    if (next.remoteReason || !next.path) {
      await stopBackend()
    } else if (activeBackend) {
      try {
        await ensureBackend(orca, next.path)
      } catch {
        // Panel will display latest status on refresh
      }
    }
    orca.panels.post('workspace.switched', next)
    void syncStatusBar(orca)
  })

  orca.commands.register('evolve.refreshStatus', async () => {
    activeWorkspace = await resolveFocusedWorkspace(orca)
    if (activeWorkspace.path && !activeWorkspace.remoteReason) {
      try {
        await ensureBackend(orca)
      } catch {
        // Status bar will report disconnected state gracefully
      }
    }
    const bar = await syncStatusBar(orca)
    orca.panels.post('panel.command', { command: 'focus-triage' })
    return bar.tooltip
  })

  orca.commands.register('evolve.quickSearch', () => {
    orca.panels.post('panel.command', { command: 'quick-search' })
    return 'Opened Evolve Studio quick search.'
  })
}

export async function deactivate(): Promise<void> {
  await stopBackend()
}
