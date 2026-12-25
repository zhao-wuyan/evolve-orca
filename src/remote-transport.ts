import { spawn, type ChildProcess } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { arch, homedir, hostname, platform, userInfo } from 'node:os'
import { resolve } from 'node:path'
import { deflateRawSync, gunzipSync } from 'node:zlib'
import type { BackendErrorCode, RemoteTransportKind, RemoteIntegrationRequest, RemoteIntegrationResponse } from './protocol'
import { projectRuntimeGzip } from './project-runtime'

// Keep the shell command small. Both the fixed program and its input travel on stdin.
const projectRunner = `const {program,root,request}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const src=require('node:zlib').gunzipSync(Buffer.from(program,'base64')).toString('utf8');
const run=new Function('require','return '+src)(require);
process.stdout.write(JSON.stringify(run(root,request)))`

export const REMOTE_BRIDGE_SCRIPT_VERSION = 6
export const REMOTE_BRIDGE_DIR_NAME = 'orca-bridges'
export const REMOTE_BRIDGE_FILE_NAME = 'orca-bridge.cjs'
export const REMOTE_BRIDGE_META_FILE_NAME = 'client.json'

export interface RemoteClientIdentity {
  clientId: string
  hostname: string
  platform: string
  arch: string
  pluginVersion: string
}

export interface TerminalBridgeScriptArtifact {
  version: number
  hash: string
  fullScript: string
  compressedBase64: string
}

export class RemoteBackendError extends Error {
  readonly code: BackendErrorCode
  readonly bin?: string | null

  constructor(code: BackendErrorCode, message: string, bin?: string | null) {
    super(message)
    this.name = 'RemoteBackendError'
    this.code = code
    this.bin = bin ?? null
  }
}

export function isEnvironmentMissingErrorCode(code: BackendErrorCode | null | undefined): boolean {
  return code === 'evolve_missing' || code === 'node_missing' || code === 'cli_outdated'
}

let cachedPluginVersion: string | null = null

export function readOwnPluginVersion(): string {
  if (cachedPluginVersion) return cachedPluginVersion
  try {
    const manifestUrl = new URL('../orca-plugin.json', import.meta.url)
    const parsed = JSON.parse(readFileSync(manifestUrl, 'utf8')) as { version?: unknown }
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      cachedPluginVersion = parsed.version.trim()
      return cachedPluginVersion
    }
  } catch {
    // fallback if manifest cannot be read
  }
  cachedPluginVersion = '0.0.0'
  return cachedPluginVersion
}

export function sanitizeClientIdSegment(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 24)
  return cleaned || 'client'
}

export function resolveLocalClientIdentity(override?: Partial<RemoteClientIdentity>): RemoteClientIdentity {
  const host = (override?.hostname ?? hostname() ?? 'client').trim() || 'client'
  const plat = (override?.platform ?? platform()).trim() || 'unknown'
  const cpuArch = (override?.arch ?? arch()).trim() || 'unknown'
  const pluginVersion = (override?.pluginVersion ?? readOwnPluginVersion()).trim() || '0.0.0'
  if (override?.clientId && /^[a-z0-9][a-z0-9._-]{0,47}$/i.test(override.clientId.trim())) {
    return {
      clientId: override.clientId.trim().toLowerCase(),
      hostname: host,
      platform: plat,
      arch: cpuArch,
      pluginVersion,
    }
  }
  let user = ''
  try {
    user = userInfo().username || ''
  } catch {
    user = ''
  }
  const slug = sanitizeClientIdSegment(host)
  const suffix = createHash('sha256')
    .update(`${host}|${plat}|${cpuArch}|${user}`)
    .digest('hex')
    .slice(0, 8)
  return {
    clientId: `${slug}-${suffix}`,
    hostname: host,
    platform: plat,
    arch: cpuArch,
    pluginVersion,
  }
}

export function classifyBackendError(
  err: unknown,
  context?: { isRemote?: boolean; bin?: string | null },
): { code: BackendErrorCode; message: string; bin?: string | null } {
  if (err instanceof RemoteBackendError) {
    return {
      code: err.code,
      message: err.message,
      bin: err.bin ?? context?.bin ?? null,
    }
  }
  const message = err instanceof Error ? err.message : String(err ?? 'Unknown error')
  const bin = context?.bin ?? null

  const tagged = /EVOLVE_ERR_CODE:(evolve_missing|node_missing|cli_outdated|ssh_failed|host_unreachable)\b/i.exec(message)
  if (tagged?.[1]) {
    return { code: tagged[1].toLowerCase() as BackendErrorCode, message, bin }
  }

  if (
    /node:\s*(?:command )?not found/i.test(message) ||
    /'node'\s+is not recognized/i.test(message) ||
    /spawn\s+node\s+ENOENT/i.test(message) ||
    /Ensure Node\.js is installed/i.test(message) ||
    /waiting for Node\.js bootstrap/i.test(message)
  ) {
    return { code: 'node_missing', message, bin }
  }

  if (
    /\bENOENT\b/i.test(message) ||
    /evolve(?:\.cmd)?:\s*(?:command )?not found/i.test(message) ||
    /command not found.*\bevolve\b/i.test(message) ||
    /'[^']*evolve[^']*'\s+is not recognized/i.test(message) ||
    /is not recognized as an internal or external command/i.test(message) ||
    /不是内部或外部命令|系统找不到指定/i.test(message) ||
    /evolve exited \((?:127|9009)\)/i.test(message) ||
    /exited before ready \(code (?:127|9009)\)/i.test(message) ||
    /Failed to launch "[^"]*evolve/i.test(message)
  ) {
    return { code: 'evolve_missing', message, bin }
  }

  if (
    /EVOLVE_PANEL_TOKEN/i.test(message) ||
    /Health(?: check returned)? HTTP (?:401|403|404)/i.test(message) ||
    /unknown (?:command|option|subcommand).*?(?:ui|kb|--format)/i.test(message)
  ) {
    return { code: 'cli_outdated', message, bin }
  }

  if (
    /not an Evolve\/Git workspace/i.test(message) ||
    /Orca Bot directory has not initialized Evolve or Git/i.test(message)
  ) {
    return { code: 'workspace_uninitialized', message, bin }
  }

  if (
    /No active (?:local )?Orca workspace/i.test(message) ||
    /Workspace unavailable/i.test(message)
  ) {
    return { code: 'workspace_missing', message, bin }
  }

  if (
    /via SSH/i.test(message) ||
    /No SSH target resolved/i.test(message) ||
    /Permission denied \(publickey/i.test(message) ||
    /Host key verification failed/i.test(message) ||
    /SSH \([^)]+\) exited/i.test(message)
  ) {
    return { code: 'ssh_failed', message, bin }
  }

  if (
    /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH/i.test(message) ||
    /Failed to create remote bridge terminal/i.test(message) ||
    /Orca terminal bridge failed/i.test(message) ||
    /Timed out waiting for remote/i.test(message) ||
    /environment.*(?:offline|disconnected|not connected)/i.test(message)
  ) {
    return { code: 'host_unreachable', message, bin }
  }

  return { code: 'unknown', message, bin }
}

export function parseJsonResponseSafe(raw: string): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return { raw }
  }
}

export function buildWorkspaceSelectionError(status: number, data: unknown, remote = true): Error {
  const errMsg =
    data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
      ? (data as { error: string }).error.trim()
      : ''
  const base = remote ? 'Remote workspace selection failed' : 'Workspace selection failed'
  const message = errMsg ? `${base} (${status}): ${errMsg}` : `${base} (${status})`
  if (status === 400 && /not an Evolve\/Git workspace/i.test(errMsg)) {
    return new RemoteBackendError('workspace_uninitialized', message)
  }
  return new Error(message)
}

async function postHttpWorkspaceSelect(baseUrl: string, token: string, root: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/v1/workspaces/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Evolve-Token': token },
    body: JSON.stringify({ root }),
    signal: AbortSignal.timeout(6_000),
  })
  const raw = await res.text()
  const data = parseJsonResponseSafe(raw)
  if (!res.ok || (data && typeof data === 'object' && (data as { ok?: unknown }).ok === false)) {
    throw buildWorkspaceSelectionError(res.status, data, true)
  }
}

export interface SshConfigHostEntry {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

export interface OrcaEnvironmentInfo {
  id: string
  name: string
  runtimeId?: string | null
  lastUsedAt?: number | null
  endpointHost: string | null
  endpoints: Array<{ kind?: string; endpoint?: string }>
}

export interface OrcaRemoteWorktreeRow {
  id: string
  instanceId?: string | null
  identityKey?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  displayName: string | null
  lastActivityAt?: number | null
}

export interface BridgeCliExecResult {
  exitCode: number | null
  stdout: string
  stderr: string
}

export interface BridgeReadFileResult {
  found: boolean
  content?: string
  truncated?: boolean
  size?: number
  error?: string
}

export interface RemoteBackendClient {
  transport: RemoteTransportKind
  hostKey: string
  root: string
  url: string | null
  token: string
  relayToken?: string | null
  version: string | null
  apiVersion: number | null
  capabilities: string[]
  platform?: string | null
  environmentId?: string | null
  sshTarget?: string | null
  bridgeCached?: boolean
  bridgePath?: string | null
  bridgeClientId?: string | null
  request(input: {
    method: 'GET' | 'POST'
    path: string
    queryString: string
    body?: Record<string, unknown>
    signal: AbortSignal
    timeoutMs: number
  }): Promise<{ status: number; data: unknown }>
  selectWorkspace(root: string): Promise<void>
  runCli(input: {
    args: string[]
    cwd?: string
    signal: AbortSignal
    timeoutMs: number
    onStdout?: (chunk: string) => void
    onStderr?: (chunk: string) => void
  }): Promise<BridgeCliExecResult>
  writeApiKey(input: { root: string; scope: 'project' | 'global'; apiKey: string }): Promise<void>
  readConfig(root: string): Promise<{ project: Record<string, unknown>; global: Record<string, unknown> }>
  writePreview(input: { root: string; fileName: string; content: string }): Promise<{ ok: boolean; error?: string }>
  readFile(input: { root: string; relPath: string; maxBytes?: number }): Promise<BridgeReadFileResult>
  checkAlive(): Promise<boolean>
  remoteIntegration(request: RemoteIntegrationRequest): Promise<RemoteIntegrationResponse>
  startEventStream(onEvent: (event: 'agent' | 'mutation', data: unknown) => void): () => void
  onUnexpectedExit(listener: (reason: string) => void): void
  stop(): Promise<void>
}

export type OrcaCliRunner = (
  cliArgs: string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>

const FRAME_RE = /\b(EV[RBQE]):([A-Za-z0-9_-]+):(\d+):(\d+):([A-Za-z0-9+/=]*)/g
const SAFE_SSH_TARGET_RE = /^[A-Za-z0-9._@:[\]-]+$/
const SAFE_USERNAME_RE = /^[a-z_][a-z0-9._-]{0,31}$/i
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export function posixShellQuote(arg: string): string {
  return `'${String(arg).replace(/'/g, "'\\''")}'`
}

export function isPrivateOrTailscaleHost(rawHost: string | null | undefined): boolean {
  const host = (rawHost ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return false
  if (host === 'localhost' || host === '::1') return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  const m172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (m172) {
    const second = Number(m172[1])
    if (second >= 16 && second <= 31) return true
  }
  const m100 = host.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (m100) {
    const second = Number(m100[1])
    if (second >= 64 && second <= 127) return true
  }
  if (/^(?:fc|fd|fe[89ab])[0-9a-f]{0,2}:/i.test(host)) return true
  return false
}

export function extractEndpointHost(
  endpoints: Array<{ kind?: string; endpoint?: string }> | null | undefined,
): string | null {
  if (!Array.isArray(endpoints)) return null
  for (const ep of endpoints) {
    const raw = typeof ep?.endpoint === 'string' ? ep.endpoint.trim() : ''
    if (!raw) continue
    try {
      const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `ws://${raw}`
      const parsed = new URL(normalized)
      if (parsed.hostname) return parsed.hostname.replace(/^\[|\]$/g, '')
    } catch {
      // ignore invalid endpoint URL
    }
  }
  return null
}

export function parseWslUncPath(
  rawPath: string | null | undefined,
): { distro: string; linuxPath: string } | null {
  if (!rawPath) return null
  const normalized = rawPath.trim().replace(/\//g, '\\')
  const match = normalized.match(/^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(?:\\(.*))?$/i)
  if (!match) return null
  const distro = match[1]?.trim()
  if (!distro) return null
  const rest = (match[2] ?? '').replace(/\\+/g, '/').replace(/^\/+/, '')
  return {
    distro,
    linuxPath: rest ? `/${rest}` : '/',
  }
}

export function parseSshConfig(content: string): SshConfigHostEntry[] {
  const entries: SshConfigHostEntry[] = []
  let current: SshConfigHostEntry[] = []
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const match = line.match(/^(\S+)(?:\s*=\s*|\s+)(.+)$/)
    if (!match) continue
    const key = match[1]!.toLowerCase()
    const val = match[2]!.trim().replace(/^"|"$/g, '')
    if (key === 'host') {
      current = []
      for (const token of val.split(/\s+/)) {
        const alias = token.trim()
        if (!alias || alias.includes('*') || alias.includes('?') || alias.startsWith('!')) continue
        const entry: SshConfigHostEntry = { alias }
        entries.push(entry)
        current.push(entry)
      }
    } else if (current.length > 0) {
      if (key === 'hostname') {
        for (const entry of current) entry.hostName = val
      } else if (key === 'user') {
        for (const entry of current) entry.user = val
      } else if (key === 'port') {
        const port = Number(val)
        if (Number.isFinite(port) && port > 0 && port <= 65535) {
          for (const entry of current) entry.port = port
        }
      }
    }
  }
  return entries
}

export function readLocalSshConfig(configPath = resolve(homedir(), '.ssh', 'config')): SshConfigHostEntry[] {
  try {
    if (!existsSync(configPath)) return []
    return parseSshConfig(readFileSync(configPath, 'utf8'))
  } catch {
    return []
  }
}

export function parseRemoteSshTargetMap(raw: string | null | undefined): Map<string, string> {
  const map = new Map<string, string>()
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return map
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          const key = k.trim()
          const val = typeof v === 'string' ? v.trim() : ''
          if (key && val) map.set(key.toLowerCase(), val)
        }
        return map
      }
    } catch {
      // fall through to line-based parsing
    }
  }
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    const val = line.slice(eqIdx + 1).trim()
    if (key && val) {
      map.set(key.toLowerCase(), val)
    }
  }
  return map
}

export function inferUnixUserFromPaths(paths: string[]): string | null {
  const counts = new Map<string, number>()
  for (const p of paths) {
    if (!p) continue
    const normalized = p.replace(/\\/g, '/')
    const match = normalized.match(/^\/(?:home|Users)\/([^/]+)(?:\/|$)/)
    const user = match?.[1]?.trim()
    if (!user || !SAFE_USERNAME_RE.test(user)) continue
    counts.set(user, (counts.get(user) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = 0
  for (const [user, count] of counts.entries()) {
    if (count > bestCount) {
      best = user
      bestCount = count
    }
  }
  return best
}

export function resolveSshTargetCandidates(input: {
  hostId?: string | null
  environmentId?: string | null
  hostName?: string | null
  endpointHost?: string | null
  sshTargetMap?: Map<string, string>
  sshConfigEntries?: SshConfigHostEntry[]
  inferredUser?: string | null
}): string[] {
  const out: string[] = []
  const push = (candidate: string | null | undefined) => {
    const trimmed = (candidate ?? '').trim()
    if (!trimmed || !SAFE_SSH_TARGET_RE.test(trimmed)) return
    if (!out.includes(trimmed)) out.push(trimmed)
  }

  const keys = [
    input.hostId,
    input.environmentId,
    input.hostName,
    input.endpointHost,
  ]
    .map((k) => (k ?? '').trim().toLowerCase())
    .filter(Boolean)

  if (input.sshTargetMap) {
    for (const key of keys) {
      push(input.sshTargetMap.get(key))
    }
  }

  const entries = input.sshConfigEntries ?? []
  const hostNameLower = (input.hostName ?? '').trim().toLowerCase()
  const endpointLower = (input.endpointHost ?? '').trim().toLowerCase()
  for (const entry of entries) {
    if (hostNameLower && entry.alias.toLowerCase() === hostNameLower) {
      push(entry.alias)
    }
  }
  for (const entry of entries) {
    if (endpointLower && entry.hostName?.toLowerCase() === endpointLower) {
      push(entry.alias)
    }
  }

  if (input.endpointHost) {
    if (input.inferredUser && SAFE_USERNAME_RE.test(input.inferredUser)) {
      push(`${input.inferredUser}@${input.endpointHost}`)
    }
    push(input.endpointHost)
  }

  if (input.hostId?.startsWith('ssh:') && input.hostName && SAFE_SSH_TARGET_RE.test(input.hostName.trim())) {
    push(input.hostName.trim())
  }

  return out
}

export function stripGitBranchPrefix(branch: string | null | undefined): string | null {
  if (!branch) return null
  const trimmed = branch.trim()
  if (!trimmed) return null
  return trimmed.replace(/^refs\/heads\//i, '')
}

export function matchRemoteWorktree(
  context: { workspaceId?: string | null; displayName?: string | null; branch?: string | null },
  worktrees: OrcaRemoteWorktreeRow[],
): OrcaRemoteWorktreeRow | null {
  if (!worktrees.length) return null
  const ctxId = (context.workspaceId ?? '').trim()
  if (ctxId) {
    const exact = worktrees.find(
      (wt) =>
        wt.id === ctxId ||
        wt.identityKey === ctxId ||
        (wt.identityKey && `identity:${wt.identityKey}` === ctxId),
    )
    if (exact) return exact

    const pathSuffixMatch = ctxId.match(/::(\/[^\r\n]+|[A-Za-z]:[\\/][^\r\n]+)$/)
    if (pathSuffixMatch?.[1]) {
      const targetPath = pathSuffixMatch[1].replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      const byPath = worktrees.find(
        (wt) => wt.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === targetPath,
      )
      if (byPath) return byPath
    }

    const allUuids = ctxId.match(new RegExp(UUID_RE.source, 'gi'))
    if (allUuids) {
      // Check trailing UUIDs first because composite IDs put env/repo UUID before instance UUID
      for (let i = allUuids.length - 1; i >= 0; i -= 1) {
        const uuid = allUuids[i]!.toLowerCase()
        const byUuid = worktrees.find(
          (wt) =>
            wt.instanceId?.toLowerCase() === uuid ||
            wt.identityKey?.toLowerCase().includes(uuid) ||
            wt.id.toLowerCase().includes(uuid),
        )
        if (byUuid) return byUuid
      }
    }
  }

  const ctxName = (context.displayName ?? '').trim()
  const ctxBranch = stripGitBranchPrefix(context.branch)
  if (!ctxBranch && /^folder:/i.test(context.workspaceId ?? '')) {
    return null
  }
  const candidates = worktrees.filter((wt) => {
    const wtName = (wt.displayName ?? '').trim()
    const wtBranch = stripGitBranchPrefix(wt.branch)
    if (ctxName && ctxBranch) {
      return (wtName === ctxName && wtBranch === ctxBranch) || wtBranch === ctxBranch || wtName === ctxName
    }
    if (ctxBranch) return wtBranch === ctxBranch
    if (ctxName) return wtName === ctxName
    return false
  })
  if (candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0]!

  const exactBoth = candidates.filter((wt) => {
    const wtName = (wt.displayName ?? '').trim()
    const wtBranch = stripGitBranchPrefix(wt.branch)
    return (!ctxName || wtName === ctxName) && (!ctxBranch || wtBranch === ctxBranch)
  })
  const pool = exactBoth.length > 0 ? exactBoth : candidates
  pool.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  return pool[0] ?? null
}

export function encodeBridgeFrames(
  prefix: 'EVQ' | 'EVR' | 'EVB' | 'EVE',
  id: string,
  payload: unknown,
  chunkSize = 56,
): string[] {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  const total = Math.max(1, Math.ceil(b64.length / chunkSize))
  const frames: string[] = []
  for (let i = 0; i < total; i += 1) {
    const chunk = b64.slice(i * chunkSize, (i + 1) * chunkSize)
    frames.push(`${prefix}:${id}:${i + 1}:${total}:${chunk}`)
  }
  return frames
}

export interface AssembledBridgeFrame {
  prefix: 'EVQ' | 'EVR' | 'EVB' | 'EVE'
  id: string
  payload: unknown
}

export class BridgeFrameAssembler {
  private readonly pending = new Map<string, { total: number; parts: Map<number, string> }>()

  feedLine(line: string): AssembledBridgeFrame[] {
    const completed: AssembledBridgeFrame[] = []
    if (!line || !line.includes(':')) return completed
    FRAME_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = FRAME_RE.exec(line)) !== null) {
      const prefix = match[1] as 'EVQ' | 'EVR' | 'EVB' | 'EVE'
      const id = match[2]!
      const seq = Number(match[3])
      const total = Number(match[4])
      const chunk = match[5] ?? ''
      if (!Number.isInteger(seq) || !Number.isInteger(total) || seq < 1 || total < 1 || seq > total || total > 10000) {
        continue
      }
      const key = `${prefix}:${id}`
      let entry = this.pending.get(key)
      if (!entry || entry.total !== total) {
        entry = { total, parts: new Map() }
        this.pending.set(key, entry)
      }
      entry.parts.set(seq, chunk)
      if (entry.parts.size === total) {
        this.pending.delete(key)
        let b64 = ''
        for (let i = 1; i <= total; i += 1) {
          b64 += entry.parts.get(i) ?? ''
        }
        try {
          const decoded = Buffer.from(b64, 'base64').toString('utf8')
          completed.push({ prefix, id, payload: JSON.parse(decoded) })
        } catch {
          // ignore malformed frame payload
        }
      }
    }
    return completed
  }

  clear(): void {
    this.pending.clear()
  }
}

export function allocateLocalLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.unref()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      server.close((err) => {
        if (err) rejectPort(err)
        else if (port > 0) resolvePort(port)
        else rejectPort(new Error('Failed to allocate local loopback port'))
      })
    })
  })
}

export function buildRemoteEnvPathPrefix(): string {
  return [
    '$HOME/.local/share/mise/shims',
    '$HOME/.local/bin',
    '$HOME/.npm-global/bin',
    '$HOME/.nvm/current/bin',
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ].join(':')
}

function splitRemoteBin(rawBin: string): { cmd: string; prefixArgs: string[] } {
  const trimmed = rawBin.trim()
  if (!trimmed) return { cmd: 'evolve', prefixArgs: [] }
  const parts = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  const cleaned = parts.map((p) => p.replace(/^["']|["']$/g, '')).filter(Boolean)
  if (!cleaned.length) return { cmd: 'evolve', prefixArgs: [] }
  return { cmd: cleaned[0]!, prefixArgs: cleaned.slice(1) }
}

/**
 * Compact, self-contained Node.js watchdog executed on a remote POSIX/WSL host.
 * Reads EVOLVE_PANEL_TOKEN from stdin line 1 (never argv), spawns `evolve kb ui --port 0`,
 * exits immediately if evolve exits, and kills evolve cleanly when stdin closes (EOF).
 */
export function buildRemoteWatchdogScript(root: string, remoteBin = ''): string {
  const { cmd, prefixArgs } = splitRemoteBin(remoteBin)
  const cfgJson = JSON.stringify({ root, cmd, prefixArgs })
  return [
    `const{spawn}=require('node:child_process');`,
    `const cfg=${cfgJson};`,
    `let buf='',started=false,child=null;`,
    `function go(tok){`,
    `if(started)return;started=true;`,
    `const a=[...cfg.prefixArgs,'kb','ui','--root',cfg.root,'--port','0','--format','json'];`,
    `const win=process.platform==='win32'&&/\\.(cmd|bat)$/i.test(cfg.cmd);`,
    `const bin=win?(process.env.ComSpec||'cmd.exe'):cfg.cmd;`,
    `const fa=win?['/d','/s','/c',cfg.cmd,...a]:a;`,
    `child=spawn(bin,fa,{cwd:cfg.root,env:{...process.env,EVOLVE_PANEL_TOKEN:tok},stdio:['ignore','inherit','inherit'],windowsHide:true});`,
    `child.once('error',e=>{const tag=e&&e.code==='ENOENT'?'EVOLVE_ERR_CODE:evolve_missing:':'';process.stderr.write(tag+String(e&&e.message||e)+'\\n');process.exit(e&&e.code==='ENOENT'?127:1);});`,
    `child.once('exit',c=>process.exit(c??1));`,
    `}`,
    `process.stdin.setEncoding('utf8');`,
    `process.stdin.on('data',d=>{`,
    `if(started)return;buf+=d;const i=buf.indexOf('\\n');`,
    `if(i!==-1){const t=buf.slice(0,i).trim();if(!t)process.exit(2);go(t);}`,
    `});`,
    `process.stdin.on('end',()=>{if(child&&child.exitCode===null){try{child.kill('SIGTERM');}catch{}setTimeout(()=>process.exit(0),500).unref();}else process.exit(0);});`,
    `process.stdin.resume();`,
  ].join('')
}

/**
 * Workspace-agnostic CommonJS bridge module persisted per connecting client device at
 * `~/.evolve/orca-bridges/<clientId>/orca-bridge.cjs`.
 *
 * Exports `startBridge(cfg)` which:
 * - Persists/updates `<bridgeDir>/client.json` with connecting client host & version metadata
 * - Starts local `evolve kb ui --port 0` on remote 127.0.0.1 with internal random EVOLVE_PANEL_TOKEN
 * - Opens an authenticated LAN HTTP relay on 0.0.0.0:0 requiring 256-bit X-Evolve-Relay-Token
 * - Simultaneously serves Base64 framed RPC over stdin/stdout (Tier 3 firewall/relay fallback)
 * - Classifies `evolve_missing` / `cli_outdated` errors cleanly into structured `EVB:ERR` frames
 */
export function buildTerminalBridgeModuleSource(): string {
  return [
    `const{spawn}=require('node:child_process');`,
    `const http=require('node:http');`,
    `const crypto=require('node:crypto');`,
    `const fs=require('node:fs');`,
    `const os=require('node:os');`,
    `const path=require('node:path');`,
    `module.exports=function startBridge(cfg){`,
    // Only the launcher owns a terminal. Until LAN takeover, pipe both ways so
    // an unreachable LAN still has the ordinary terminal RPC transport.
    `if(cfg.enableLanRelay&&!cfg.background&&cfg.bridgePath&&require.cache[cfg.bridgePath]===module){`,
    `const entry="process.once('message',cfg=>require(cfg.bridgePath)(cfg))";`,
    `const child=spawn(process.execPath,['-e',entry],{detached:true,windowsHide:true,stdio:['pipe','pipe','ignore','ipc']});`,
    `child.once('message',msg=>{if(msg==='released')process.exit(0);});child.once('error',()=>process.exit(1));child.once('exit',code=>process.exit(code||0));`,
    `child.stdin.on('error',()=>{});process.stdin.pipe(child.stdin);child.stdout.pipe(process.stdout);`,
    `process.stdin.once('end',()=>{if(child.connected)child.disconnect();});`,
    `child.send({...cfg,background:true});return;`,
    `}`,
    `let leased=false,idleTimer,closing=false;`,
    `function renew(){`,
    `if(!cfg.background||!process.connected&&!leased)return false;`,
    `leased=true;clearTimeout(idleTimer);idleTimer=setTimeout(shutdown,cfg.idleTimeoutMs??300000);return true;`,
    `}`,
    `if(cfg.background){`,
    `process.once('disconnect',()=>{if(!leased)shutdown();});`,
    `process.stdout.on('error',()=>{if(!leased)shutdown();});`,
    `}`,
    `const integration=${gunzipSync(Buffer.from(projectRuntimeGzip, 'base64')).toString('utf8')};`,
    `if(process.platform!=='win32'){`,
    `const h=os.homedir(),add=[h+'/.local/share/mise/shims',h+'/.local/bin',h+'/.npm-global/bin',h+'/.nvm/current/bin','/usr/local/bin','/opt/homebrew/bin'];`,
    `process.env.PATH=add.join(':')+':'+(process.env.PATH||'');`,
    `}`,
    `const panelToken=crypto.randomBytes(24).toString('hex');`,
    `const relayToken=crypto.randomBytes(32).toString('hex');`,
    // A fresh key per bridge, handed over only in Orca's READY frame. The
    // relay header travels over HTTP and must not double as the project key.
    `const projectKey=crypto.randomBytes(32),seen=new Set();let highest=0;`,
    `async function projectCall({seq,data}){`,
    `if(!Number.isSafeInteger(seq)||seq<1||seq<=highest-128||seen.has(seq))throw Error('Invalid project sequence');`,
    `const iv=Buffer.alloc(12);iv.writeUIntBE(seq,4,6);`,
    `const bytes=Buffer.from(data,'base64'),dec=crypto.createDecipheriv('aes-256-gcm',projectKey,iv,{authTagLength:16});`,
    `dec.setAuthTag(bytes.subarray(-16));`,
    `const input=JSON.parse(Buffer.concat([dec.update(bytes.subarray(0,-16)),dec.final()]).toString('utf8'));`,
    // Independent concurrent polls can arrive out of order. Consume each ID once.
    `highest=Math.max(highest,seq);seen.add(seq);for(const id of seen)if(id<=highest-128)seen.delete(id);`,
    `let reply;try{`,
    `let result;`,
    `switch(input.type){`,
    `case 'lease':result={active:renew()};break;`,
    `case 'release':if(!leased||!process.connected)throw Error('Missing launcher');process.send('released');result=true;break;`,
    `case 'select':result=await selectWorkspace(input.root);break;`,
    `case 'readConfig':result=readConfig(input.root);break;`,
    `case 'writeApiKey':writeApiKey(input);result=true;break;`,
    `default:result=integration(input.root,input.request);`,
    `}`,
    `reply={result};`,
    `}catch(e){reply={error:String(e.message||e)};}`,
    `iv[0]=1;const enc=crypto.createCipheriv('aes-256-gcm',projectKey,iv);`,
    `return {data:Buffer.concat([enc.update(JSON.stringify(reply)),enc.final(),enc.getAuthTag()]).toString('base64')};`,
    `}`,
    `const ALLOWED_CLI=new Set(['kb','skill','search','code','history','session']);`,
    `let evolveUrl='',evolvePort=0,evolveRoot=cfg.root,evolveChild=null,relaySrv=null,sseAbort=null,sseRetryTimer=null,sseConnectedOnce=false,sseSeq=0,frameEvents=false,pinnedIp=null,authFails=0;`,
    `function emit(p,id,obj){`,
    `if(cfg.background&&!process.connected)return;`,
    `const b=Buffer.from(JSON.stringify(obj),'utf8').toString('base64');`,
    `const n=Math.max(1,Math.ceil(b.length/56));`,
    `for(let i=0;i<n;i++)process.stdout.write(p+':'+id+':'+(i+1)+':'+n+':'+b.slice(i*56,(i+1)*56)+'\\n');`,
    `}`,
    `function writeClientMeta(){`,
    `if(!cfg.bridgeDir||!cfg.client)return;`,
    `try{`,
    `fs.mkdirSync(cfg.bridgeDir,{recursive:true});`,
    `const mp=path.join(cfg.bridgeDir,${JSON.stringify(REMOTE_BRIDGE_META_FILE_NAME)});`,
    `let prev=null;try{if(fs.existsSync(mp))prev=JSON.parse(fs.readFileSync(mp,'utf8'));}catch{}`,
    `const now=new Date().toISOString();`,
    `const meta={`,
    `clientId:cfg.client.clientId,`,
    `hostname:cfg.client.hostname,`,
    `platform:cfg.client.platform,`,
    `arch:cfg.client.arch,`,
    `pluginVersion:cfg.client.pluginVersion,`,
    `scriptVersion:cfg.scriptVersion,`,
    `scriptHash:cfg.scriptHash,`,
    `remoteHostname:os.hostname(),`,
    `remotePlatform:process.platform,`,
    `updatedAt:cfg.bridgeCached&&prev&&prev.updatedAt?prev.updatedAt:now,`,
    `lastConnectedAt:now`,
    `};`,
    `const tmp=mp+'.tmp.'+process.pid;`,
    `try{fs.writeFileSync(tmp,JSON.stringify(meta,null,2)+'\\n',{encoding:'utf8',mode:0o600});fs.renameSync(tmp,mp);}`,
    `catch{fs.writeFileSync(mp,JSON.stringify(meta,null,2)+'\\n',{encoding:'utf8',mode:0o600});}`,
    `}catch{}`,
    `}`,
    `function safeTok(cand){`,
    `if(typeof cand!=='string'||cand.length!==relayToken.length)return false;`,
    `return crypto.timingSafeEqual(Buffer.from(cand),Buffer.from(relayToken));`,
    `}`,
    `function normIp(ip){return String(ip||'').replace(/^::ffff:/i,'');}`,
    `function hasLocalIp(ip){if(!ip)return false;const nif=os.networkInterfaces();for(const list of Object.values(nif)){for(const a of(list||[])){if(a&&normIp(a.address)===normIp(ip))return true;}}return false;}`,
    `function spawnEv(args,cwd,extraEnv){`,
    `const fa=[...(cfg.prefixArgs||[]),...args];`,
    `const isWin=process.platform==='win32';`,
    `const bin=isWin&&!/\\.(exe|cmd|bat)$/i.test(cfg.cmd)?cfg.cmd+'.cmd':cfg.cmd;`,
    `const useCmd=isWin&&/\\.(cmd|bat)$/i.test(bin);`,
    `const sb=useCmd?(process.env.ComSpec||'cmd.exe'):bin;`,
    `const sa=useCmd?['/d','/s','/c',bin,...fa]:fa;`,
    `return spawn(sb,sa,{cwd:cwd||evolveRoot,env:{...process.env,...(extraEnv||{})},stdio:['ignore','pipe','pipe'],windowsHide:true});`,
    `}`,
    `function runCli(args,cwd,timeoutMs){`,
    `if(!Array.isArray(args)||!args.length||!ALLOWED_CLI.has(String(args[0])))return Promise.resolve({exitCode:1,stdout:'',stderr:'Disallowed CLI subcommand'});`,
    `return new Promise(res=>{`,
    `const ch=spawnEv(args,cwd);let out='',err='',done=false;`,
    `const t=setTimeout(()=>{if(!done){done=true;try{ch.kill();}catch{}res({exitCode:124,stdout:out,stderr:err||'CLI timed out'});}},Math.min(Math.max(timeoutMs||120000,1000),300000));`,
    `ch.stdout.on('data',d=>out+=d.toString('utf8'));`,
    `ch.stderr.on('data',d=>err+=d.toString('utf8'));`,
    `ch.once('error',e=>{if(!done){done=true;clearTimeout(t);res({exitCode:1,stdout:out,stderr:String(e.message||e)});}});`,
    `ch.once('close',c=>{if(!done){done=true;clearTimeout(t);res({exitCode:c,stdout:out,stderr:err});}});`,
    `});`,
    `}`,
    `function writeApiKey(b){`,
    `const k=String(b.apiKey||'').trim();if(!k||/[\\r\\n]/.test(k))throw new Error('Invalid API key');`,
    `const fp=b.scope==='global'?path.resolve(os.homedir(),'.evolve','config.json'):path.resolve(b.root||evolveRoot,'.evolve','config.json');`,
    `fs.mkdirSync(path.dirname(fp),{recursive:true});`,
    `let ex={};try{if(fs.existsSync(fp)){const p=JSON.parse(fs.readFileSync(fp,'utf8'));if(p&&typeof p==='object'&&!Array.isArray(p))ex=p;}}catch{}`,
    `ex.apiKey=k;fs.writeFileSync(fp,JSON.stringify(ex,null,2)+'\\n',{encoding:'utf8',mode:0o600});return{ok:true};`,
    `}`,
    `function readJsonSafe(fp){try{if(!fs.existsSync(fp))return{};const p=JSON.parse(fs.readFileSync(fp,'utf8').replace(/^\\uFEFF/,''));return p&&typeof p==='object'&&!Array.isArray(p)?p:{};}catch{return{};}}`,
    `function readConfig(r){`,
    `const rr=r||evolveRoot;`,
    `return{project:readJsonSafe(path.resolve(rr,'.evolve','config.json')),global:readJsonSafe(path.resolve(os.homedir(),'.evolve','config.json'))};`,
    `}`,
    `function writePreview(b){`,
    `const rr=b.root||evolveRoot;const fn=path.basename(String(b.fileName||'preview.evolve-md'));`,
    `const dir=path.resolve(rr,'.evolve','.preview');fs.mkdirSync(dir,{recursive:true});`,
    `const gi=path.resolve(dir,'.gitignore');if(!fs.existsSync(gi))fs.writeFileSync(gi,'*\\n','utf8');`,
    `fs.writeFileSync(path.resolve(dir,fn),String(b.content||''),'utf8');return{ok:true};`,
    `}`,
    `function readFileSafe(b){`,
    `const rr=path.resolve(b.root||evolveRoot);const tp=path.resolve(rr,String(b.relPath||''));`,
    `if(!tp.startsWith(rr+path.sep)&&tp!==rr)return{found:false,error:'Path outside workspace'};`,
    `if(!fs.existsSync(tp))return{found:false};`,
    `const st=fs.statSync(tp);if(!st.isFile())return{found:false};`,
    `const max=Math.min(Number(b.maxBytes)||262144,1048576);`,
    `const buf=fs.readFileSync(tp);const trunc=buf.length>max;`,
    `return{found:true,content:(trunc?buf.subarray(0,max):buf).toString('utf8'),truncated:trunc,size:buf.length};`,
    `}`,
    `async function selectWorkspace(root){`,
    `const r=await doHttp('POST','/api/v1/workspaces/select','',{root},5000);`,
    `if(r.status<200||r.status>=300||r.data?.ok===false){const msg=typeof r.data?.error==='string'&&r.data.error.trim()?': '+r.data.error.trim():'';throw Error('Remote workspace selection failed ('+r.status+')'+msg);}`,
    `evolveRoot=root;return true;`,
    `}`,
    `async function doHttp(m,p,qs,body,to){`,
    `if(typeof p!=='string'||!p.startsWith('/api/v1/')||p.includes('..')||p.includes('://'))throw new Error('Invalid API path');`,
    `const res=await fetch(evolveUrl+p+(qs||''),{method:m==='POST'?'POST':'GET',headers:{'X-Evolve-Token':panelToken,...(m==='POST'?{'Content-Type':'application/json'}:{})},...(m==='POST'?{body:JSON.stringify(body||{})}:{}),signal:AbortSignal.timeout(Math.min(Math.max(to||30000,1000),115000))});`,
    `const raw=await res.text();let data=null;if(raw){try{data=JSON.parse(raw);}catch{data={raw};}}`,
    `return{status:res.status,data};`,
    `}`,
    `async function startSse(attempt=0){`,
    `if(sseAbort||closing||!frameEvents||!evolveUrl)return;if(sseRetryTimer){clearTimeout(sseRetryTimer);sseRetryTimer=null;}`,
    `const ac=new AbortController();sseAbort=ac;let authRejected=false;`,
    `try{`,
    `const res=await fetch(evolveUrl+'/api/v1/events?token='+encodeURIComponent(panelToken),{signal:ac.signal});`,
    `if(res.status===401||res.status===403){authRejected=true;return;}`,
    `if(!res.ok||!res.body)return;`,
    `const reconnected=sseConnectedOnce;sseConnectedOnce=true;attempt=0;`,
    `if(reconnected&&frameEvents&&!ac.signal.aborted){emit('EVE','e'+(++sseSeq),{event:'mutation',data:{source:'sse-reconnect'}});}`,
    `const rd=res.body.getReader(),dec=new TextDecoder();let buf='',ev='message',dl=[];`,
    `const flush=()=>{if(!dl.length)return;const raw=dl.join('\\n');dl=[];if(frameEvents&&(ev==='agent'||ev==='mutation')){let p=raw;try{p=JSON.parse(raw);}catch{}emit('EVE','e'+(++sseSeq),{event:ev,data:p});}ev='message';};`,
    `while(!ac.signal.aborted){const{value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\\n'))!==-1){const l=buf.slice(0,i).replace(/\\r$/,'');buf=buf.slice(i+1);if(!l)flush();else if(l.startsWith('event:'))ev=l.slice(6).trim();else if(l.startsWith('data:'))dl.push(l.slice(5).trim());}}`,
    `}catch{}finally{`,
    `if(sseAbort===ac)sseAbort=null;`,
    `if(!authRejected&&!closing&&!ac.signal.aborted&&frameEvents&&evolveUrl&&(!evolveChild||evolveChild.exitCode===null)){`,
    `const delay=Math.min(1000*Math.pow(2,Math.min(attempt,4)),15000);`,
    `sseRetryTimer=setTimeout(()=>{sseRetryTimer=null;if(!closing&&frameEvents&&!sseAbort)void startSse(attempt+1);},delay);`,
    `if(typeof sseRetryTimer.unref==='function')sseRetryTimer.unref();`,
    `}`,
    `}`,
    `}`,
    `function shutdown(){`,
    `if(closing)return;closing=true;clearTimeout(idleTimer);`,
    `if(sseRetryTimer){clearTimeout(sseRetryTimer);sseRetryTimer=null;}`,
    `try{sseAbort&&sseAbort.abort();}catch{}try{relaySrv&&relaySrv.close();}catch{}`,
    `if(evolveChild&&evolveChild.pid&&evolveChild.exitCode===null){`,
    `if(process.platform==='win32'){`,
    `const killer=spawn('taskkill.exe',['/PID',String(evolveChild.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});`,
    `killer.once('error',()=>evolveChild.kill());killer.once('exit',c=>{if(c)evolveChild.kill();});`,
    `}else evolveChild.kill();`,
    `}`,
    `setTimeout(()=>process.exit(0),cfg.background?1500:120).unref();`,
    `}`,
    `process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);`,
    `function hasBinOnPath(c){`,
    `if(!c)return false;`,
    `const isW=process.platform==='win32';`,
    `if(path.isAbsolute(c)||/[\\\\/]/.test(c)){if(fs.existsSync(c))return true;if(isW){for(const x of['.exe','.cmd','.bat']){if(fs.existsSync(c+x))return true;}}return false;}`,
    `const dirs=(process.env.PATH||process.env.Path||'').split(path.delimiter);`,
    `const exts=isW?['','.exe','.cmd','.bat']:[''];`,
    `for(const d of dirs){const t=d.trim().replace(/^"|"$/g,'');if(!t)continue;for(const x of exts){if(fs.existsSync(path.join(t,c+x)))return true;}}`,
    `return false;}`,
    `function makeCodedErr(code,msg){const e=new Error(msg);e.evCode=code;return e;}`,
    `async function main(){`,
    `writeClientMeta();`,
    `evolveChild=spawnEv(['kb','ui','--root',cfg.root,'--port','0','--format','json'],cfg.root,{EVOLVE_PANEL_TOKEN:panelToken});`,
    `const st=await new Promise((ok,no)=>{`,
    `let out='',err='';const tm=setTimeout(()=>no(new Error('Timed out starting evolve kb ui: '+err.trim())),15000);`,
    `evolveChild.once('error',e=>{clearTimeout(tm);if(e&&e.code==='ENOENT')no(makeCodedErr('evolve_missing','Command "'+cfg.cmd+'" not found (ENOENT)'));else no(e);});`,
    `evolveChild.stderr.on('data',d=>err+=d.toString('utf8'));`,
    `evolveChild.stdout.on('data',d=>{out+=d.toString('utf8');const i=out.indexOf('{');if(i<0)return;const t=out.slice(i).trim();try{const p=JSON.parse(t);if(p.url){clearTimeout(tm);ok(p);}}catch{}});`,
    `evolveChild.once('exit',c=>{`,
    `clearTimeout(tm);`,
    `const em=err.trim();`,
    `if(c===127||c===9009||/not recognized|不是内部或外部命令|command not found|ENOENT|cannot find the path|系统找不到指定/i.test(em)||(!out.trim()&&!hasBinOnPath(cfg.cmd))){no(makeCodedErr('evolve_missing','Command "'+cfg.cmd+'" not found (exit '+c+'): '+em));return;}`,
    `if(/unknown (?:command|option|subcommand)/i.test(em)){no(makeCodedErr('cli_outdated','evolve CLI does not support kb ui: '+em));return;}`,
    `no(new Error('evolve exited ('+c+'): '+em));`,
    `});`,
    `});`,
    `evolveUrl=st.url;evolveRoot=st.root||cfg.root;evolvePort=Number(new URL(evolveUrl).port);`,
    `const hr=await fetch(evolveUrl+'/api/v1/health',{headers:{'X-Evolve-Token':panelToken},signal:AbortSignal.timeout(5000)});`,
    `if(!hr.ok){const c=(hr.status===401||hr.status===403||hr.status===404)?'cli_outdated':'';throw makeCodedErr(c,'Health HTTP '+hr.status);}`,
    `const health=await hr.json();`,
    `let relayPort=0;`,
    `if(cfg.enableLanRelay){`,
    `relaySrv=http.createServer(async(req,res)=>{`,
    `const ip=normIp(req.socket&&req.socket.remoteAddress);`,
    `if(!safeTok(req.headers['x-evolve-relay-token'])){`,
    `authFails++;res.writeHead(401,{'Content-Type':'application/json'});res.end('{"error":"unauthorized"}');`,
    `if(authFails>=5){try{relaySrv.close();}catch{}}return;}`,
    `if(pinnedIp&&ip!==pinnedIp){res.writeHead(403,{'Content-Type':'application/json'});res.end('{"error":"peer_ip_mismatch"}');return;}`,
    `if(!pinnedIp&&ip)pinnedIp=ip;`,
    `const u=req.url||'/';`,
    `if(u==='/_bridge/ping'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,root:evolveRoot,version:health.version||null,apiVersion:health.apiVersion||1,capabilities:health.capabilities||[],platform:process.platform}));return;}`,
    `if(u.startsWith('/_bridge/')){`,
    `const chunks=[];for await(const c of req)chunks.push(c);let body={};try{body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{}`,
    `try{`,
    `let out;`,
    `if(u==='/_bridge/cli')out=await runCli(Array.isArray(body.args)?body.args:[],body.cwd||evolveRoot,body.timeoutMs);`,
    `else if(u==='/_bridge/write-preview')out=writePreview(body);`,
    `else if(u==='/_bridge/read-file')out=readFileSafe(body);`,
    `else if(u==='/_bridge/integration'&&req.method==='POST'){`,
    `try{out=await projectCall(body);}catch{res.writeHead(400);res.end('{"error":"Invalid project request"}');return;}}`,
    `else{res.writeHead(404);res.end('{}');return;}`,
    `res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(out));`,
    `}catch(e){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:String(e&&e.message||e)}));}`,
    `return;}`,
    `if(!u.startsWith('/api/v1/')||u.includes('..')){res.writeHead(403);res.end('{}');return;}`,
    `const pr=http.request({hostname:'127.0.0.1',port:evolvePort,path:u,method:req.method,headers:{'host':'127.0.0.1:'+evolvePort,'x-evolve-token':panelToken,...(req.headers['content-type']?{'content-type':req.headers['content-type']}:{}),...(req.headers['accept']?{'accept':req.headers['accept']}:{})}},up=>{`,
    `res.writeHead(up.statusCode||502,up.headers);up.pipe(res);`,
    `});`,
    `pr.on('error',e=>{if(!res.headersSent){res.writeHead(502);res.end(JSON.stringify({error:String(e.message||e)}));}});`,
    `req.pipe(pr);`,
    `});`,
    `const bindAddr=hasLocalIp(cfg.bindHost)?cfg.bindHost:'0.0.0.0';`,
    `await new Promise((ok,no)=>{relaySrv.once('error',no);relaySrv.listen(0,bindAddr,()=>{relayPort=relaySrv.address().port;ok();});}).catch(()=>{relayPort=0;});`,
    `}`,
    `evolveChild.once('exit',()=>{emit('EVB','ERR',{error:'Evolve backend exited'});shutdown();});`,
    `const pend=new Map();`,
    `const re=/EVQ:([A-Za-z0-9_-]+):(\\d+):(\\d+):([A-Za-z0-9+/=]*)/g;`,
    `let ib='';`,
    `async function onReq(id,q){`,
    `try{`,
    `if(q.type==='health')emit('EVR',id,{ok:true,result:{alive:true}});`,
    `else if(q.type==='http')emit('EVR',id,{ok:true,result:await doHttp(q.method,q.path,q.qs,q.body,q.timeoutMs)});`,
    `else if(q.type==='select'){const result=await selectWorkspace(q.root);emit('EVR',id,{ok:true,result});}`,
    `else if(q.type==='cli')emit('EVR',id,{ok:true,result:await runCli(q.args||[],q.cwd||evolveRoot,q.timeoutMs)});`,
    `else if(q.type==='writeApiKey')emit('EVR',id,{ok:true,result:writeApiKey(q)});`,
    `else if(q.type==='readConfig')emit('EVR',id,{ok:true,result:readConfig(q.root)});`,
    `else if(q.type==='writePreview')emit('EVR',id,{ok:true,result:writePreview(q)});`,
    `else if(q.type==='readFile')emit('EVR',id,{ok:true,result:readFileSafe(q)});`,
    `else if(q.type==='integration')emit('EVR',id,{ok:true,result:integration(q.root,q.request)});`,
    `else if(q.type==='enableEvents'){frameEvents=Boolean(q.enabled);if(frameEvents){void startSse();}else{if(sseRetryTimer){clearTimeout(sseRetryTimer);sseRetryTimer=null;}try{sseAbort&&sseAbort.abort();}catch{}}emit('EVR',id,{ok:true});}`,
    `else if(q.type==='shutdown'){emit('EVR',id,{ok:true});shutdown();}`,
    `else emit('EVR',id,{ok:false,error:'Unknown type'});`,
    `}catch(e){emit('EVR',id,{ok:false,error:String(e&&e.message||e)});}`,
    `}`,
    `process.stdin.setEncoding('utf8');`,
    `process.stdin.on('data',d=>{`,
    `ib+=d;let i;`,
    `while((i=ib.indexOf('\\n'))!==-1){`,
    `const l=ib.slice(0,i);ib=ib.slice(i+1);re.lastIndex=0;let m;`,
    `while((m=re.exec(l))!==null){`,
    `const id=m[1],seq=+m[2],tot=+m[3],ch=m[4];`,
    `let e=pend.get(id);if(!e||e.t!==tot){e={t:tot,p:new Map()};pend.set(id,e);}`,
    `e.p.set(seq,ch);if(e.p.size===tot){pend.delete(id);let s='';for(let k=1;k<=tot;k++)s+=e.p.get(k)||'';try{void onReq(id,JSON.parse(Buffer.from(s,'base64').toString('utf8')));}catch{}}`,
    `}}});`,
    `process.stdin.resume();`,
    `emit('EVB','READY',{ok:true,background:!!cfg.background,relayPort,relayToken,projectKey:relayPort?projectKey.toString('base64'):undefined,version:health.version||null,apiVersion:health.apiVersion||1,capabilities:health.capabilities||[],root:evolveRoot,platform:process.platform,bridgeCached:Boolean(cfg.bridgeCached),bridgePath:cfg.bridgePath||null,clientId:cfg.client&&cfg.client.clientId||null});`,
    `}`,
    `main().catch(e=>{emit('EVB','ERR',{code:e&&e.evCode||'',bin:cfg.cmd,error:String(e&&e.message||e)});shutdown();});`,
    `};`,
  ].join('')
}

let cachedBridgeArtifact: TerminalBridgeScriptArtifact | null = null

export function getTerminalBridgeScriptArtifact(): TerminalBridgeScriptArtifact {
  if (cachedBridgeArtifact) return cachedBridgeArtifact
  const body = buildTerminalBridgeModuleSource()
  const hash = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12)
  const fullScript = `// EVOLVE_BRIDGE_META:${REMOTE_BRIDGE_SCRIPT_VERSION}:${hash}\n${body}`
  const compressedBase64 = deflateRawSync(Buffer.from(fullScript, 'utf8')).toString('base64')
  cachedBridgeArtifact = {
    version: REMOTE_BRIDGE_SCRIPT_VERSION,
    hash,
    fullScript,
    compressedBase64,
  }
  return cachedBridgeArtifact
}

/**
 * Compact, shell-metacharacter-safe Node.js bootstrapper typed into `orca terminal create`.
 * Avoids Linux PTY MAX_CANON (4096 B) and Windows cmd.exe (8191 B) single-line limits:
 * 1. Checks per-device persisted bridge at `~/.evolve/orca-bridges/<clientId>/orca-bridge.cjs`.
 *    Verifies both version (`REMOTE_BRIDGE_SCRIPT_VERSION`) and SHA-256 body hash.
 * 2. Cache HIT: emits `EVB:BOOT` with `{ needScript: 0, cur, clientId }` and immediately executes
 *    the cached bridge module (zero upload round-trips).
 * 3. Cache MISS / outdated / corrupted: emits `EVB:BOOT` with `{ needScript: 1, cur, clientId }`,
 *    receives compressed `orca-bridge.cjs` between `EVBOOT_BEGIN:` and `:EVBOOT_END`, atomically
 *    persists it to `~/.evolve/orca-bridges/<clientId>/orca-bridge.cjs`, and runs it.
 */
export function buildTerminalBridgeBootstrapCommand(options?: {
  root?: string
  remoteBin?: string
  enableLanRelay?: boolean
  bindHost?: string | null
  client?: Partial<RemoteClientIdentity>
  idleTimeoutMs?: number
}): string {
  const artifact = getTerminalBridgeScriptArtifact()
  const client = resolveLocalClientIdentity(options?.client)
  const { cmd, prefixArgs } = splitRemoteBin(options?.remoteBin ?? '')
  const cfgObj = {
    root: options?.root ?? '',
    cmd,
    prefixArgs,
    enableLanRelay: options?.enableLanRelay !== false,
    bindHost: options?.bindHost ?? null,
    client,
    idleTimeoutMs: options?.idleTimeoutMs,
    scriptVersion: artifact.version,
    scriptHash: artifact.hash,
  }
  const cfgB64 = Buffer.from(JSON.stringify(cfgObj), 'utf8').toString('base64')
  const code = [
    `const f=require('node:fs'),p=require('node:path'),o=require('node:os'),z=require('node:zlib'),cr=require('node:crypto'),I=process.stdin,O=process.stdout,NL=String.fromCharCode(10);`,
    `const C=JSON.parse(Buffer.from('${cfgB64}','base64').toString('utf8'));`,
    `const d=p.join(o.homedir(),'.evolve','${REMOTE_BRIDGE_DIR_NAME}',C.client.clientId),fp=p.join(d,'${REMOTE_BRIDGE_FILE_NAME}'),V=String(C.scriptVersion),H=String(C.scriptHash);`,
    `function er(e){O.write('EVB'+':ERR:1:1:'+Buffer.from(JSON.stringify({code:e&&e.evCode||'',bin:C.cmd,error:String(e&&e.message||e)})).toString('base64')+NL);setTimeout(()=>process.exit(1),120);}`,
    `function go(src,ch){try{let sv=0;if(src){try{f.mkdirSync(d,{recursive:true});const t=fp+'.tmp.'+process.pid;f.writeFileSync(t,src,{encoding:'utf8',mode:0o600});f.renameSync(t,fp);sv=1;}catch{try{f.writeFileSync(fp,src,{encoding:'utf8',mode:0o600});sv=1;}catch{}}}const rc={...C,bridgeCached:Boolean(ch),bridgeDir:d,bridgePath:fp};if(ch||sv){delete require.cache[fp];require(fp)(rc);}else{const m={exports:{}};new Function('require','module','exports','__filename','__dirname',src)(require,m,m.exports,fp,d);m.exports(rc);}}catch(e){er(e);}}`,
    `let ok=0,cur='';try{const s=f.readFileSync(fp,'utf8'),nl=s.indexOf(NL);if(nl>0){const m=/EVOLVE_BRIDGE_META:([0-9]+):([a-f0-9]+)/.exec(s.slice(0,nl));if(m){cur=m[1]+':'+m[2];const bh=cr.createHash('sha256').update(s.slice(nl+1),'utf8').digest('hex').slice(0,12);if(m[1]===V&&m[2]===H&&bh===H)ok=1;}}}catch{}`,
    `O.write('EVB'+':BOOT:1:1:'+Buffer.from(JSON.stringify({needScript:ok?0:1,cur,clientId:C.client.clientId})).toString('base64')+NL);`,
    `if(ok){go(null,1);}else{let b='',dn=0;function h(c){if(dn)return;b+=c;const e=b.indexOf(':EVBOOT_'+'END');if(e>=0){dn=1;I.removeListener('data',h);const s=b.indexOf('EVBOOT_'+'BEGIN:');const x=b.slice(s>=0?s+13:0,e).replace(/[^A-Za-z0-9+/=]/g,'');try{go(z.inflateRawSync(Buffer.from(x,'base64')).toString('utf8'),0);}catch(err){er(err);}}}I.setEncoding('utf8');I.on('data',h);I.resume();}`,
  ].join('')
  return `node -e "${code}"`
}

export function encodeTerminalBridgeBootstrapChunks(
  _options?: {
    root?: string
    remoteBin?: string
    enableLanRelay?: boolean
    bindHost?: string | null
    client?: Partial<RemoteClientIdentity>
  },
  chunkSize = 2048,
): string[] {
  const artifact = getTerminalBridgeScriptArtifact()
  const begin = 'EVBOOT_BEGIN:'
  const end = ':EVBOOT_END'
  if (!Number.isInteger(chunkSize) || chunkSize < begin.length) throw new RangeError('Invalid bootstrap chunk size')
  // Orca inserts a newline between sends. Only the base64 payload can span lines.
  const payload = begin + artifact.compressedBase64
  const chunks: string[] = []
  for (let i = 0; i < payload.length; i += chunkSize) {
    chunks.push(payload.slice(i, i + chunkSize))
  }
  const last = chunks.length - 1
  if (chunks[last].length + end.length <= chunkSize) chunks[last] += end
  else chunks.push(end)
  return chunks
}

function terminateProcess(child: ChildProcess | null | undefined): void {
  if (!child || child.killed || child.exitCode !== null) return
  if (process.platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      killer.once('error', () => {
        try {
          child.kill()
        } catch {
          // ignore
        }
      })
      return
    } catch {
      // fall through
    }
  }
  try {
    child.kill()
  } catch {
    // ignore
  }
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const p = JSON.parse(trimmed)
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null
  } catch {
    const first = trimmed.indexOf('{')
    const last = trimmed.lastIndexOf('}')
    if (first >= 0 && last > first) {
      try {
        const p = JSON.parse(trimmed.slice(first, last + 1))
        return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null
      } catch {
        return null
      }
    }
    return null
  }
}

async function waitForHealth(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  checkAlive?: () => string | null,
): Promise<{ version: string | null; apiVersion: number | null; capabilities: string[] }> {
  const deadline = Date.now() + timeoutMs
  let lastErr = 'Timed out waiting for health check'
  while (Date.now() < deadline) {
    const deadReason = checkAlive?.()
    if (deadReason) throw new Error(deadReason)
    try {
      const res = await fetch(`${url}/api/v1/health`, {
        headers,
        signal: AbortSignal.timeout(Math.min(2_500, Math.max(400, deadline - Date.now()))),
      })
      if (res.ok) {
        const data = (await res.json()) as {
          version?: string
          apiVersion?: number
          capabilities?: string[]
        }
        return {
          version: typeof data.version === 'string' ? data.version : null,
          apiVersion: typeof data.apiVersion === 'number' ? data.apiVersion : 1,
          capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
        }
      }
      lastErr = `Health check returned HTTP ${res.status}`
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
    await new Promise((r) => setTimeout(r, 140))
  }
  throw new Error(lastErr)
}

export function startHttpSseLoop(
  url: string,
  headers: Record<string, string>,
  onEvent: (event: 'agent' | 'mutation', data: unknown) => void,
  opts?: {
    baseReconnectMs?: number
    maxReconnectMs?: number
    fetchImpl?: typeof fetch
  },
): () => void {
  const controller = new AbortController()
  const baseMs = Math.max(10, opts?.baseReconnectMs ?? 1_000)
  const maxMs = Math.max(baseMs, opts?.maxReconnectMs ?? 15_000)
  const fetchFn = opts?.fetchImpl ?? fetch
  let retryTimer: ReturnType<typeof setTimeout> | null = null

  const waitRetry = (delayMs: number): Promise<boolean> => {
    if (controller.signal.aborted) return Promise.resolve(false)
    return new Promise<boolean>((resolveWait) => {
      const onAbort = () => {
        if (retryTimer) {
          clearTimeout(retryTimer)
          retryTimer = null
        }
        resolveWait(false)
      }
      retryTimer = setTimeout(() => {
        retryTimer = null
        controller.signal.removeEventListener('abort', onAbort)
        resolveWait(!controller.signal.aborted)
      }, delayMs)
      if (typeof (retryTimer as NodeJS.Timeout).unref === 'function') {
        ;(retryTimer as NodeJS.Timeout).unref()
      }
      controller.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  void (async () => {
    let attempt = 0
    let everConnected = false
    while (!controller.signal.aborted) {
      let authRejected = false
      try {
        const res = await fetchFn(url, { headers, signal: controller.signal })
        if (res.status === 401 || res.status === 403) {
          authRejected = true
        } else if (res.ok && res.body) {
          const isReconnect = everConnected
          everConnected = true
          attempt = 0
          if (isReconnect && !controller.signal.aborted) {
            onEvent('mutation', { source: 'sse-reconnect' })
          }
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let eventName = 'message'
          let dataLines: string[] = []
          const flush = () => {
            if (!dataLines.length) return
            const raw = dataLines.join('\n')
            dataLines = []
            if (eventName === 'agent' || eventName === 'mutation') {
              let parsed: unknown = raw
              try {
                parsed = JSON.parse(raw)
              } catch {
                // keep text
              }
              onEvent(eventName, parsed)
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
              if (!line) flush()
              else if (line.startsWith('event:')) eventName = line.slice(6).trim()
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
              idx = buffer.indexOf('\n')
            }
          }
        }
      } catch {
        // Expected on abort, transient drop, or backend close
      }
      if (authRejected || controller.signal.aborted) break
      const delayMs = Math.min(baseMs * 2 ** Math.min(attempt, 5), maxMs)
      attempt += 1
      const shouldRetry = await waitRetry(delayMs)
      if (!shouldRetry) break
    }
  })()

  return () => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    controller.abort()
  }
}

function runRemoteNodeScriptViaSpawn(
  bin: string,
  args: string[],
  stdinPayload: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<BridgeCliExecResult> {
  return new Promise((resolveRun, rejectRun) => {
    if (signal?.aborted) {
      rejectRun(new Error('Action cancelled'))
      return
    }
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let finished = false
    const onAbort = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      terminateProcess(child)
      rejectRun(new Error('Action cancelled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      signal?.removeEventListener('abort', onAbort)
      terminateProcess(child)
      resolveRun({ exitCode: 124, stdout, stderr: stderr || `Timed out after ${timeoutMs}ms` })
    }, timeoutMs)

    child.stdout?.setEncoding('utf8').on('data', (c: string) => { stdout += c })
    child.stderr?.setEncoding('utf8').on('data', (c: string) => { stderr += c })
    child.once('error', (err) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      rejectRun(err)
    })
    child.once('close', (code) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolveRun({ exitCode: code, stdout, stderr })
    })
    child.stdin?.on('error', err => {
      if (!finished && (err as NodeJS.ErrnoException).code !== 'EPIPE') rejectRun(err)
    })
    child.stdin?.end(stdinPayload, 'utf8')
  })
}

function buildSshPosixNodeCommand(nodeCode: string): string {
  const b64 = Buffer.from(nodeCode, 'utf8').toString('base64')
  const pathPrefix = buildRemoteEnvPathPrefix()
  return `sh -lc ${posixShellQuote(`export PATH="${pathPrefix}:$PATH"; exec node -e "eval(Buffer.from('${b64}','base64').toString('utf8'))"`)}`
}

function createPosixRemoteHelpers(
  execPrefix: { bin: string; prefixArgs: string[]; isWsl?: boolean },
  remoteBin: string,
) {
  const { cmd, prefixArgs } = splitRemoteBin(remoteBin)

  const runRemoteNode = (nodeCode: string, stdinJson: unknown, timeoutMs: number, signal?: AbortSignal) => {
    if (execPrefix.isWsl) {
      const b64 = Buffer.from(nodeCode, 'utf8').toString('base64')
      const pathPrefix = buildRemoteEnvPathPrefix()
      return runRemoteNodeScriptViaSpawn(
        execPrefix.bin,
        [
          ...execPrefix.prefixArgs,
          'sh',
          '-lc',
          `export PATH="${pathPrefix}:$PATH"; exec node -e "eval(Buffer.from('${b64}','base64').toString('utf8'))"`,
        ],
        JSON.stringify(stdinJson),
        timeoutMs,
        signal,
      )
    }
    return runRemoteNodeScriptViaSpawn(
      execPrefix.bin,
      [...execPrefix.prefixArgs, buildSshPosixNodeCommand(nodeCode)],
      JSON.stringify(stdinJson),
      timeoutMs,
      signal,
    )
  }

  return {
    async remoteIntegration(request: RemoteIntegrationRequest, root: string): Promise<RemoteIntegrationResponse> {
      const result = await runRemoteNode(projectRunner, { request, root, program: projectRuntimeGzip }, 30_000)
      if (result.exitCode !== 0) throw new Error(result.stderr.slice(0, 16_384) || 'Remote integration operation failed')
      if (Buffer.byteLength(result.stdout) > 8 * 1024 * 1024) throw new Error('Remote integration result too large')
      return JSON.parse(result.stdout) as RemoteIntegrationResponse
    },
    async runCli(input: {
      args: string[]
      cwd?: string
      signal: AbortSignal
      timeoutMs: number
      onStdout?: (chunk: string) => void
      onStderr?: (chunk: string) => void
    }): Promise<BridgeCliExecResult> {
      const fullArgs = [...prefixArgs, ...input.args]
      const cwd = input.cwd ?? ''
      const pathPrefix = buildRemoteEnvPathPrefix()
      const quotedCmd = [cmd, ...fullArgs].map(posixShellQuote).join(' ')
      const shellBody = `export PATH="${pathPrefix}:$PATH"; ${cwd ? `cd ${posixShellQuote(cwd)} && ` : ''}exec ${quotedCmd}`
      const spawnArgs = execPrefix.isWsl
        ? [...execPrefix.prefixArgs, 'sh', '-lc', shellBody]
        : [...execPrefix.prefixArgs, `sh -lc ${posixShellQuote(shellBody)}`]

      return new Promise<BridgeCliExecResult>((resolveRun, rejectRun) => {
        if (input.signal.aborted) {
          const err = new Error('Action cancelled') as Error & { code?: string }
          err.code = 'cancelled'
          rejectRun(err)
          return
        }
        const child = spawn(execPrefix.bin, spawnArgs, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
        let stdout = ''
        let stderr = ''
        let finished = false
        const onAbort = () => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          terminateProcess(child)
          const err = new Error('Action cancelled') as Error & { code?: string }
          err.code = 'cancelled'
          rejectRun(err)
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        const timer = setTimeout(() => {
          if (finished) return
          finished = true
          input.signal.removeEventListener('abort', onAbort)
          terminateProcess(child)
          const err = new Error(`Timed out running remote evolve CLI (${Math.round(input.timeoutMs / 1000)}s)`) as Error & {
            code?: string
          }
          err.code = 'timeout'
          rejectRun(err)
        }, input.timeoutMs)

        child.stdout?.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8')
          stdout += text
          input.onStdout?.(text)
        })
        child.stderr?.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8')
          stderr += text
          input.onStderr?.(text)
        })
        child.once('error', (err) => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          input.signal.removeEventListener('abort', onAbort)
          rejectRun(err)
        })
        child.once('close', (code) => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          input.signal.removeEventListener('abort', onAbort)
          resolveRun({ exitCode: code, stdout, stderr })
        })
      })
    },

    async writeApiKey(input: { root: string; scope: 'project' | 'global'; apiKey: string }): Promise<void> {
      const code = [
        `const fs=require('node:fs'),os=require('node:os'),path=require('node:path');`,
        `let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{`,
        `const b=JSON.parse(s);const k=String(b.apiKey||'').trim();if(!k||/[\\r\\n]/.test(k))process.exit(2);`,
        `const fp=b.scope==='global'?path.resolve(os.homedir(),'.evolve','config.json'):path.resolve(b.root,'.evolve','config.json');`,
        `fs.mkdirSync(path.dirname(fp),{recursive:true});`,
        `let ex={};try{if(fs.existsSync(fp)){const p=JSON.parse(fs.readFileSync(fp,'utf8'));if(p&&typeof p==='object'&&!Array.isArray(p))ex=p;}}catch{}`,
        `ex.apiKey=k;fs.writeFileSync(fp,JSON.stringify(ex,null,2)+'\\n',{encoding:'utf8',mode:0o600});`,
        `process.stdout.write('{"ok":true}\\n');`,
        `});process.stdin.resume();`,
      ].join('')
      const res = await runRemoteNode(code, input, 15_000)
      if (res.exitCode !== 0) {
        throw new Error(`Failed to write remote API key: ${res.stderr.trim() || `exit ${res.exitCode}`}`)
      }
    },

    async readConfig(root: string): Promise<{ project: Record<string, unknown>; global: Record<string, unknown> }> {
      const code = [
        `const fs=require('node:fs'),os=require('node:os'),path=require('node:path');`,
        `function rd(fp){try{if(!fs.existsSync(fp))return{};const p=JSON.parse(fs.readFileSync(fp,'utf8').replace(/^\\uFEFF/,''));return p&&typeof p==='object'&&!Array.isArray(p)?p:{};}catch{return{};}}`,
        `let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{`,
        `const b=JSON.parse(s||'{}');`,
        `process.stdout.write(JSON.stringify({project:rd(path.resolve(b.root||'.','.evolve','config.json')),global:rd(path.resolve(os.homedir(),'.evolve','config.json'))})+'\\n');`,
        `});process.stdin.resume();`,
      ].join('')
      const res = await runRemoteNode(code, { root }, 10_000)
      const parsed = parseJsonSafe(res.stdout)
      return {
        project: (parsed?.project && typeof parsed.project === 'object' ? parsed.project : {}) as Record<string, unknown>,
        global: (parsed?.global && typeof parsed.global === 'object' ? parsed.global : {}) as Record<string, unknown>,
      }
    },

    async writePreview(input: { root: string; fileName: string; content: string }): Promise<{ ok: boolean; error?: string }> {
      const code = [
        `const fs=require('node:fs'),path=require('node:path');`,
        `let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{`,
        `const b=JSON.parse(s);const fn=path.basename(String(b.fileName||'preview.evolve-md'));`,
        `const dir=path.resolve(b.root,'.evolve','.preview');fs.mkdirSync(dir,{recursive:true});`,
        `const gi=path.resolve(dir,'.gitignore');if(!fs.existsSync(gi))fs.writeFileSync(gi,'*\\n','utf8');`,
        `fs.writeFileSync(path.resolve(dir,fn),String(b.content||''),'utf8');process.stdout.write('{"ok":true}\\n');`,
        `});process.stdin.resume();`,
      ].join('')
      const res = await runRemoteNode(code, input, 10_000)
      return res.exitCode === 0 ? { ok: true } : { ok: false, error: res.stderr.trim() || `exit ${res.exitCode}` }
    },

    async readFile(input: { root: string; relPath: string; maxBytes?: number }): Promise<BridgeReadFileResult> {
      const code = [
        `const fs=require('node:fs'),path=require('node:path');`,
        `let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{`,
        `const b=JSON.parse(s);const rr=path.resolve(b.root);const tp=path.resolve(rr,String(b.relPath||''));`,
        `if(!tp.startsWith(rr+path.sep)&&tp!==rr){process.stdout.write(JSON.stringify({found:false,error:'Path outside workspace'})+'\\n');return;}`,
        `if(!fs.existsSync(tp)){process.stdout.write('{"found":false}\\n');return;}`,
        `const st=fs.statSync(tp);if(!st.isFile()){process.stdout.write('{"found":false}\\n');return;}`,
        `const max=Math.min(Number(b.maxBytes)||262144,1048576);const buf=fs.readFileSync(tp);const tr=buf.length>max;`,
        `process.stdout.write(JSON.stringify({found:true,content:(tr?buf.subarray(0,max):buf).toString('utf8'),truncated:tr,size:buf.length})+'\\n');`,
        `});process.stdin.resume();`,
      ].join('')
      const res = await runRemoteNode(code, input, 10_000)
      const parsed = parseJsonSafe(res.stdout)
      if (!parsed) return { found: false, error: res.stderr.trim() || 'Remote read failed' }
      return parsed as unknown as BridgeReadFileResult
    },
  }
}

export async function spawnSshTunnelBackend(options: {
  sshTarget: string
  hostKey: string
  root: string
  remoteBin?: string
  environmentId?: string | null
  connectTimeoutSec?: number
  log?: (msg: string) => void
}): Promise<RemoteBackendClient> {
  const token = randomBytes(24).toString('hex')
  const connectTimeout = Math.max(2, Math.min(30, Math.round(options.connectTimeoutSec ?? 8)))
  const sshBaseArgs = [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${connectTimeout}`,
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    options.sshTarget,
  ]
  const watchdogCode = buildRemoteWatchdogScript(options.root, options.remoteBin ?? '')
  const remoteCmd = buildSshPosixNodeCommand(watchdogCode)
  options.log?.(`Starting remote Evolve backend via SSH (${options.sshTarget}) for ${options.root}`)

  const serverChild = spawn('ssh', [...sshBaseArgs, remoteCmd], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  // Write EVOLVE_PANEL_TOKEN via stdin (never in argv), keep stdin open as EOF watchdog
  serverChild.stdin?.write(`${token}\n`, 'utf8')

  let startup: { url: string; root: string; apiVersion?: number }
  try {
    startup = await new Promise<{ url: string; root: string; apiVersion?: number }>((resolveStart, rejectStart) => {
      let stdoutBuf = ''
      let stderrBuf = ''
      const timer = setTimeout(() => {
        terminateProcess(serverChild)
        rejectStart(new Error(`Timed out starting remote Evolve over SSH (${options.sshTarget}). ${stderrBuf.trim()}`))
      }, 15_000)

      const fail = (err: Error) => {
        clearTimeout(timer)
        rejectStart(err)
      }
      serverChild.once('error', (err) => fail(new Error(`Failed to spawn ssh: ${err.message}`)))
      serverChild.stderr?.on('data', (c: Buffer) => {
        stderrBuf += c.toString('utf8')
      })
      serverChild.stdout?.on('data', (c: Buffer) => {
        stdoutBuf += c.toString('utf8')
        const idx = stdoutBuf.indexOf('{')
        if (idx < 0) return
        const candidate = stdoutBuf.slice(idx).trim()
        try {
          const parsed = JSON.parse(candidate) as { url?: string; root?: string; apiVersion?: number }
          if (typeof parsed.url === 'string' && parsed.url) {
            clearTimeout(timer)
            resolveStart({ url: parsed.url, root: parsed.root ?? options.root, apiVersion: parsed.apiVersion })
          }
        } catch {
          // wait for full JSON
        }
      })
      serverChild.once('exit', (code) => {
        const msg = `SSH (${options.sshTarget}) exited before ready (code ${code ?? 'null'}). ${stderrBuf.trim()}`.trim()
        const { cmd } = splitRemoteBin(options.remoteBin ?? '')
        const classified = classifyBackendError(new Error(msg), { isRemote: true, bin: cmd })
        if (classified.code !== 'unknown') {
          fail(new RemoteBackendError(classified.code, msg, classified.bin))
        } else {
          fail(new Error(msg))
        }
      })
    })
  } catch (err) {
    terminateProcess(serverChild)
    throw err
  }

  let remotePort = 0
  try {
    remotePort = Number(new URL(startup.url).port)
  } catch {
    remotePort = 0
  }
  if (!remotePort) {
    terminateProcess(serverChild)
    throw new Error(`Invalid remote Evolve URL returned via SSH: ${startup.url}`)
  }

  const localPort = await allocateLocalLoopbackPort()
  const tunnelArgs = [
    '-N', '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=8',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
    options.sshTarget,
  ]
  const tunnelChild = spawn('ssh', tunnelArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let tunnelStderr = ''
  tunnelChild.stderr?.on('data', (c: Buffer) => {
    tunnelStderr += c.toString('utf8')
  })

  const localUrl = `http://127.0.0.1:${localPort}`
  let health: { version: string | null; apiVersion: number | null; capabilities: string[] }
  try {
    health = await waitForHealth(
      localUrl,
      { 'X-Evolve-Token': token },
      9_000,
      () => {
        if (tunnelChild.exitCode !== null) {
          return `SSH port-forward exited (${tunnelChild.exitCode}): ${tunnelStderr.trim()}`
        }
        if (serverChild.exitCode !== null) {
          return `Remote Evolve SSH session exited (${serverChild.exitCode})`
        }
        return null
      },
    )
  } catch (err) {
    terminateProcess(tunnelChild)
    try {
      serverChild.stdin?.end()
    } catch {
      // ignore
    }
    terminateProcess(serverChild)
    throw err
  }

  const helpers = createPosixRemoteHelpers(
    { bin: 'ssh', prefixArgs: sshBaseArgs },
    options.remoteBin ?? '',
  )
  let stopped = false
  let exitListener: ((reason: string) => void) | null = null
  const handleExit = (reason: string) => {
    if (stopped) return
    stopped = true
    terminateProcess(tunnelChild)
    terminateProcess(serverChild)
    exitListener?.(reason)
  }
  serverChild.once('exit', () => handleExit(`Remote SSH Evolve backend (${options.sshTarget}) exited.`))
  tunnelChild.once('exit', () => handleExit(`SSH tunnel (${options.sshTarget}) closed.`))

  const client: RemoteBackendClient = {
    transport: 'ssh',
    hostKey: options.hostKey,
    root: startup.root,
    url: localUrl,
    token,
    version: health.version,
    apiVersion: health.apiVersion ?? startup.apiVersion ?? 1,
    capabilities: health.capabilities,
    environmentId: options.environmentId ?? null,
    sshTarget: options.sshTarget,
    async request(input) {
      const res = await fetch(`${localUrl}${input.path}${input.queryString}`, {
        method: input.method,
        headers: {
          'X-Evolve-Token': token,
          ...(input.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(input.method === 'POST' ? { body: JSON.stringify(input.body ?? {}) } : {}),
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]),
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
      return { status: res.status, data }
    },
    async checkAlive() {
      try {
        const res = await fetch(`${localUrl}/api/v1/health`, {
          headers: { 'X-Evolve-Token': token }, signal: AbortSignal.timeout(2_000),
        })
        return res.ok
      } catch { return false }
    },
    async remoteIntegration(request) { return helpers.remoteIntegration(request, client.root) },
    async selectWorkspace(root: string) {
      await postHttpWorkspaceSelect(localUrl, token, root)
      client.root = root
    },
    runCli: helpers.runCli,
    writeApiKey: helpers.writeApiKey,
    readConfig: helpers.readConfig,
    writePreview: helpers.writePreview,
    readFile: helpers.readFile,
    startEventStream(onEvent) {
      return startHttpSseLoop(
        `${localUrl}/api/v1/events?token=${encodeURIComponent(token)}`,
        {},
        onEvent,
      )
    },
    onUnexpectedExit(listener) {
      exitListener = listener
    },
    async stop() {
      if (stopped) return
      stopped = true
      try {
        serverChild.stdin?.end()
      } catch {
        // ignore
      }
      terminateProcess(tunnelChild)
      terminateProcess(serverChild)
    },
  }
  return client
}

export async function spawnWslBackend(options: {
  distro: string
  hostKey: string
  linuxRoot: string
  remoteBin?: string
  log?: (msg: string) => void
}): Promise<RemoteBackendClient> {
  const token = randomBytes(24).toString('hex')
  const watchdogCode = buildRemoteWatchdogScript(options.linuxRoot, options.remoteBin ?? '')
  const b64 = Buffer.from(watchdogCode, 'utf8').toString('base64')
  const pathPrefix = buildRemoteEnvPathPrefix()
  options.log?.(`Starting WSL Evolve backend (${options.distro}) for ${options.linuxRoot}`)

  const child = spawn(
    'wsl.exe',
    [
      '-d',
      options.distro,
      '--',
      'sh',
      '-lc',
      `export PATH="${pathPrefix}:$PATH"; exec node -e "eval(Buffer.from('${b64}','base64').toString('utf8'))"`,
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  child.stdin?.write(`${token}\n`, 'utf8')

  let startup: { url: string; root: string; apiVersion?: number }
  try {
    startup = await new Promise<{ url: string; root: string; apiVersion?: number }>((resolveStart, rejectStart) => {
      let stdoutBuf = ''
      let stderrBuf = ''
      const timer = setTimeout(() => {
        terminateProcess(child)
        rejectStart(new Error(`Timed out starting WSL Evolve (${options.distro}). ${stderrBuf.trim()}`))
      }, 15_000)
      child.once('error', (err) => {
        clearTimeout(timer)
        rejectStart(err)
      })
      child.stderr?.on('data', (c: Buffer) => {
        stderrBuf += c.toString('utf8')
      })
      child.stdout?.on('data', (c: Buffer) => {
        stdoutBuf += c.toString('utf8')
        const idx = stdoutBuf.indexOf('{')
        if (idx < 0) return
        try {
          const parsed = JSON.parse(stdoutBuf.slice(idx).trim()) as { url?: string; root?: string; apiVersion?: number }
          if (parsed.url) {
            clearTimeout(timer)
            resolveStart({ url: parsed.url, root: parsed.root ?? options.linuxRoot, apiVersion: parsed.apiVersion })
          }
        } catch {
          // wait
        }
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        const msg = `WSL Evolve (${options.distro}) exited (${code ?? 'null'}). ${stderrBuf.trim()}`.trim()
        const { cmd } = splitRemoteBin(options.remoteBin ?? '')
        const classified = classifyBackendError(new Error(msg), { isRemote: true, bin: cmd })
        if (classified.code !== 'unknown') {
          rejectStart(new RemoteBackendError(classified.code, msg, classified.bin))
        } else {
          rejectStart(new Error(msg))
        }
      })
    })
  } catch (err) {
    terminateProcess(child)
    throw err
  }

  const health = await waitForHealth(startup.url, { 'X-Evolve-Token': token }, 6_000)
  const helpers = createPosixRemoteHelpers(
    { bin: 'wsl.exe', prefixArgs: ['-d', options.distro, '--'], isWsl: true },
    options.remoteBin ?? '',
  )
  let stopped = false
  let exitListener: ((reason: string) => void) | null = null
  child.once('exit', () => {
    if (stopped) return
    stopped = true
    exitListener?.(`WSL Evolve backend (${options.distro}) exited.`)
  })

  const client: RemoteBackendClient = {
    transport: 'wsl',
    hostKey: options.hostKey,
    root: startup.root,
    url: startup.url,
    token,
    version: health.version,
    apiVersion: health.apiVersion ?? startup.apiVersion ?? 1,
    capabilities: health.capabilities,
    async request(input) {
      const res = await fetch(`${startup.url}${input.path}${input.queryString}`, {
        method: input.method,
        headers: {
          'X-Evolve-Token': token,
          ...(input.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(input.method === 'POST' ? { body: JSON.stringify(input.body ?? {}) } : {}),
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]),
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
      return { status: res.status, data }
    },
    async checkAlive() {
      try {
        const res = await fetch(`${startup.url}/api/v1/health`, {
          headers: { 'X-Evolve-Token': token }, signal: AbortSignal.timeout(2_000),
        })
        return res.ok
      } catch { return false }
    },
    async remoteIntegration(request) { return helpers.remoteIntegration(request, client.root) },
    async selectWorkspace(root: string) {
      await postHttpWorkspaceSelect(startup.url, token, root)
      client.root = root
    },
    runCli: helpers.runCli,
    writeApiKey: helpers.writeApiKey,
    readConfig: helpers.readConfig,
    writePreview: helpers.writePreview,
    readFile: helpers.readFile,
    startEventStream(onEvent) {
      return startHttpSseLoop(`${startup.url}/api/v1/events?token=${encodeURIComponent(token)}`, {}, onEvent)
    },
    onUnexpectedExit(listener) {
      exitListener = listener
    },
    async stop() {
      if (stopped) return
      stopped = true
      try {
        child.stdin?.end()
      } catch {
        // ignore
      }
      terminateProcess(child)
    },
  }
  return client
}

interface BridgeReady {
  relayPort?: number
  relayToken?: string
  projectKey?: string
  version?: string | null
  apiVersion?: number | null
  capabilities?: string[]
  root?: string
  platform?: string
  bridgeCached?: boolean
  bridgePath?: string | null
  clientId?: string | null
  background?: boolean
}

// Only stopped LAN clients are eligible for reuse. Keep the sequence shared
// across reconnects: a new client must never reuse a nonce with the same key.
type ParkedRelay = { ready: BridgeReady; sequence: number; expiry?: ReturnType<typeof setTimeout> }
const parkedRelays = new Map<string, ParkedRelay>()


/**
 * Tier 2 + Tier 3: Zero-SSH Orca Terminal Bridge.
 * 1. Spawns remote Node bridge inside `orca terminal create --environment <envId>`.
 * 2. Handshakes `{ relayPort, relayToken }` over the E2EE Orca terminal channel.
 * 3. If the remote endpoint is a private/Tailscale IP and `http://<host>:<relayPort>/_bridge/ping`
 *    answers within 1.8s -> upgrades to `lan-relay` (fast direct LAN HTTP + real SSE).
 * 4. Otherwise stays on `terminal-relay` (Base64 framed RPC over `terminal send` + `terminal read --cursor`).
 */
export async function spawnOrcaTerminalBridgeBackend(options: {
  environmentId: string
  hostKey: string
  root: string
  remoteEndpointHost?: string | null
  remoteBin?: string
  client?: Partial<RemoteClientIdentity>
  runOrcaCli: OrcaCliRunner
  log?: (msg: string) => void
}): Promise<RemoteBackendClient> {
  const enableLanRelay = isPrivateOrTailscaleHost(options.remoteEndpointHost)
  const clientIdentity = resolveLocalClientIdentity(options.client)
  const artifact = getTerminalBridgeScriptArtifact()
  // The environment owns the relay. A workspace is selected on the live service, not part of its identity.
  const reuseKey = JSON.stringify([
    options.environmentId, options.hostKey, options.remoteEndpointHost, clientIdentity.clientId, options.remoteBin, artifact.hash,
  ])
  const parked = parkedRelays.get(reuseKey)
  if (parked) {
    parkedRelays.delete(reuseKey)
    clearTimeout(parked.expiry)
  }
  let readyPayload: BridgeReady | null = parked?.ready ?? null
  let terminalHandle = ''
  const closeTerminal = async () => {
    if (!terminalHandle) return true
    const closed = await options.runOrcaCli(
      ['terminal', 'close', '--environment', options.environmentId, '--terminal', terminalHandle, '--tab', '--json'],
      8_000,
    ).catch(() => null)
    if (!closed || closed.exitCode !== 0 || parseJsonSafe(closed.stdout)?.ok === false) return false
    terminalHandle = ''
    return true
  }

  const launchTerminal = async () => {
    const { cmd: expectedBin } = splitRemoteBin(options.remoteBin ?? '')
    const bootstrapCmd = buildTerminalBridgeBootstrapCommand({
      root: options.root,
      remoteBin: options.remoteBin,
      enableLanRelay,
      bindHost: enableLanRelay ? options.remoteEndpointHost : null,
      client: clientIdentity,
    })
    const bootstrapChunks = encodeTerminalBridgeBootstrapChunks()
    options.log?.(
      `Starting Orca terminal bridge on environment ${options.environmentId} for ${options.root} (client=${clientIdentity.clientId}, script=v${artifact.version}:${artifact.hash})`,
    )

    const bridgeTitle = `Evolve Bridge (${clientIdentity.hostname || 'remote'})`
    const createRes = await options.runOrcaCli(
      [
        'terminal',
        'create',
        '--environment',
        options.environmentId,
        '--worktree',
        `path:${options.root}`,
        '--title',
        bridgeTitle,
        '--command',
        bootstrapCmd,
        '--json',
      ],
      20_000,
    )
    const createParsed = parseJsonSafe(createRes.stdout)
    const createResult =
      createParsed && createParsed.ok === true && createParsed.result && typeof createParsed.result === 'object'
        ? (createParsed.result as Record<string, unknown>)
        : null
    const terminalObj =
      createResult?.terminal && typeof createResult.terminal === 'object'
        ? (createResult.terminal as Record<string, unknown>)
        : null
    terminalHandle = String(
      createResult?.terminalHandle ??
        createResult?.handle ??
        terminalObj?.handle ??
        terminalObj?.id ??
        '',
    ).trim()
    if (createRes.exitCode !== 0 || !terminalHandle) {
      const errMsg =
        (createParsed?.error && typeof createParsed.error === 'object'
          ? String((createParsed.error as Record<string, unknown>).message ?? '')
          : '') ||
        createRes.stderr.trim() ||
        createRes.stdout.trim() ||
        'Failed to create remote bridge terminal'
      throw new Error(`Orca terminal bridge failed: ${errMsg}`)
    }
    return bootstrapChunks
  }

  const parseCursor = (val: unknown): string | null => {
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
    return null
  }

  const assembler = new BridgeFrameAssembler()
  let cursor: string | null = null
  let stopped = false
  let exitListener: ((reason: string) => void) | null = null
  const pendingRpc = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let eventCallback: ((event: 'agent' | 'mutation', data: unknown) => void) | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let pollInFlight = false
  let sendQueue: Promise<void> = Promise.resolve()
  const recentTailLines: string[] = []

  const terminalGone = (res: { stdout: string; stderr: string }) =>
    /terminal[_ -](?:not[_ -]found|closed|exited)|no such terminal|terminal [^\n]{0,120} (?:not found|has exited)/i.test(res.stderr + res.stdout)

  function bridgeExited(reason: string) {
    if (stopped) return
    stopped = true
    clearInterval(heartbeat)
    clearTimeout(pollTimer ?? undefined)
    eventCallback = null
    for (const waiter of pendingRpc.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(reason))
    }
    pendingRpc.clear()
    exitListener?.(reason)
  }

  const readDelta = async (): Promise<{ frames: AssembledBridgeFrame[]; status: string }> => {
    const allFrames: AssembledBridgeFrame[] = []
    let status = 'running'
    for (let page = 0; page < 8; page += 1) {
      const args = [
        'terminal',
        'read',
        '--environment',
        options.environmentId,
        '--terminal',
        terminalHandle,
        '--limit',
        '1000',
        '--json',
      ]
      if (cursor !== null) {
        args.push('--cursor', cursor)
      }
      const res = await options.runOrcaCli(args, 15_000)
      const parsed = parseJsonSafe(res.stdout)
      const term =
        parsed && parsed.ok === true && parsed.result && typeof parsed.result === 'object'
          ? ((parsed.result as Record<string, unknown>).terminal as Record<string, unknown> | undefined)
          : undefined
      if (!term) {
        if (terminalGone(res)) return { frames: allFrames, status: 'exited' }
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || 'Failed to read remote bridge terminal')
        }
        break
      }
      status = typeof term.status === 'string' ? term.status : status
      const lines = Array.isArray(term.tail) ? term.tail : []
      for (const line of lines) {
        if (typeof line === 'string') {
          const trimmed = line.trim()
          if (trimmed && !trimmed.startsWith('EVB:') && !trimmed.startsWith('EVR:') && !trimmed.startsWith('EVE:')) {
            recentTailLines.push(trimmed)
            if (recentTailLines.length > 12) recentTailLines.shift()
          }
          allFrames.push(...assembler.feedLine(line))
        }
      }
      const nextCursor = parseCursor(term.nextCursor)
      const latestCursor = parseCursor(term.latestCursor)
      if (nextCursor !== null) {
        cursor = nextCursor
      }
      if (!term.limited || nextCursor === null || (latestCursor !== null && nextCursor === latestCursor)) {
        break
      }
    }
    return { frames: allFrames, status }
  }


  const formatTailHint = (): string => {
    const snippet = recentTailLines.slice(-4).join(' | ').slice(0, 260)
    return snippet ? ` (terminal output: ${snippet})` : ''
  }

  const throwBridgeErrFrame = (payload: unknown): never => {
    const rec = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const msg = typeof rec.error === 'string' && rec.error.trim() ? rec.error.trim() : 'Remote bridge error'
    const rawCode = typeof rec.code === 'string' ? rec.code.trim() : ''
    const bin = typeof rec.bin === 'string' && rec.bin.trim() ? rec.bin.trim() : expectedBin
    if (
      rawCode === 'evolve_missing' ||
      rawCode === 'node_missing' ||
      rawCode === 'cli_outdated' ||
      rawCode === 'ssh_failed' ||
      rawCode === 'host_unreachable'
    ) {
      throw new RemoteBackendError(rawCode, msg, bin)
    }
    const classified = classifyBackendError(new Error(msg), { isRemote: true, bin })
    throw new RemoteBackendError(classified.code, msg, classified.bin)
  }

  let needScriptUpload = !parked
  let remoteCachedVersion = ''
  if (!readyPayload) {
    try {
      const bootstrapChunks = await launchTerminal()
      // Phase 1: Wait for compact bootstrapper to start Node and report EVB:BOOT (cache hit vs needScript)
      let booted = false
      const bootDeadline = Date.now() + 12_000
      while (Date.now() < bootDeadline) {
        const { frames, status } = await readDelta()
        for (const f of frames) {
          if (f.prefix === 'EVB' && f.id === 'BOOT') {
            booted = true
            if (f.payload && typeof f.payload === 'object') {
              const bp = f.payload as { needScript?: unknown; cur?: unknown }
              if (bp.needScript === 0 || bp.needScript === false) {
                needScriptUpload = false
              }
              if (typeof bp.cur === 'string') {
                remoteCachedVersion = bp.cur
              }
            }
            // readDelta already advanced the cursor past this entire batch. A
            // cached bridge can report READY or ERR in the same read as BOOT.
            continue
          }
          if (f.prefix === 'EVB' && f.id === 'READY' && f.payload && typeof f.payload === 'object') {
            readyPayload = f.payload as typeof readyPayload
            needScriptUpload = false
            booted = true
            break
          }
          if (f.prefix === 'EVB' && f.id === 'ERR') {
            throwBridgeErrFrame(f.payload)
          }
        }
        if (booted) break
        if (status === 'exited') {
          const msg = `Remote Evolve bridge terminal exited before bootstrap ready. Ensure Node.js is installed on the remote host.${formatTailHint()}`
          const classified = classifyBackendError(new Error(msg), { isRemote: true, bin: expectedBin })
          throw new RemoteBackendError(
            classified.code === 'unknown' ? 'node_missing' : classified.code,
            msg,
            expectedBin,
          )
        }
        await new Promise((r) => setTimeout(r, 250))
      }
      if (!booted) {
        throw new RemoteBackendError(
          'node_missing',
          `Timed out waiting for Node.js bootstrap in remote terminal (12s). Ensure \`node\` is on PATH on the remote host.${formatTailHint()}`,
          expectedBin,
        )
      }

      // Phase 2: Stream compressed bridge module only when missing or version/hash differs on remote host
      if (!readyPayload && needScriptUpload) {
        options.log?.(
          remoteCachedVersion
            ? `Updating remote bridge script (~/.evolve/${REMOTE_BRIDGE_DIR_NAME}/${clientIdentity.clientId}/${REMOTE_BRIDGE_FILE_NAME}: ${remoteCachedVersion} -> ${artifact.version}:${artifact.hash})`
            : `Installing remote bridge script (~/.evolve/${REMOTE_BRIDGE_DIR_NAME}/${clientIdentity.clientId}/${REMOTE_BRIDGE_FILE_NAME}, v${artifact.version}:${artifact.hash})`,
        )
        for (const chunk of bootstrapChunks) {
          const sendRes = await options.runOrcaCli(
            [
              'terminal',
              'send',
              '--environment',
              options.environmentId,
              '--terminal',
              terminalHandle,
              '--text',
              chunk,
              '--enter',
              '--json',
            ],
            12_000,
          )
          if (sendRes.exitCode !== 0) {
            throw new Error(sendRes.stderr.trim() || 'Failed to upload bridge payload to remote terminal')
          }
        }
      } else if (!readyPayload) {
        options.log?.(
          `Reusing cached remote bridge script (~/.evolve/${REMOTE_BRIDGE_DIR_NAME}/${clientIdentity.clientId}/${REMOTE_BRIDGE_FILE_NAME}, v${artifact.version}:${artifact.hash})`,
        )
      }

      // Phase 3: Wait for bridge to start `evolve kb ui` and emit EVB:READY
      const deadline = Date.now() + 25_000
      while (!readyPayload && Date.now() < deadline) {
        const { frames, status } = await readDelta()
        for (const f of frames) {
          if (f.prefix === 'EVB' && f.id === 'READY' && f.payload && typeof f.payload === 'object') {
            readyPayload = f.payload as typeof readyPayload
            break
          }
          if (f.prefix === 'EVB' && f.id === 'ERR') {
            throwBridgeErrFrame(f.payload)
          }
        }
        if (readyPayload) break
        if (status === 'exited') {
          const msg = `Remote Evolve bridge terminal exited before ready. Ensure Node.js and \`evolve\` CLI are installed on the remote host.${formatTailHint()}`
          const classified = classifyBackendError(new Error(msg), { isRemote: true, bin: expectedBin })
          throw new RemoteBackendError(
            classified.code === 'unknown' ? 'evolve_missing' : classified.code,
            msg,
            expectedBin,
          )
        }
        await new Promise((r) => setTimeout(r, 350))
      }
      if (!readyPayload) {
        throw new RemoteBackendError(
          'host_unreachable',
          `Timed out waiting for remote Evolve bridge handshake (25s). Ensure \`node\` and \`evolve\` are on PATH on the remote host.${formatTailHint()}`,
          expectedBin,
        )
      }
    } catch (err) {
      await closeTerminal()
      throw err
    }
  }

  const relayPort = typeof readyPayload.relayPort === 'number' ? readyPayload.relayPort : 0
  const relayToken = typeof readyPayload.relayToken === 'string' ? readyPayload.relayToken : ''
  const projectKey = Buffer.from(readyPayload.projectKey ?? '', 'base64')
  const lease: ParkedRelay = parked ?? { ready: readyPayload, sequence: 0 }
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let handedOff = false
  let lanRelayUrl: string | null = null

  // Tier 2 handshake probe: upgrade to direct LAN HTTP + SSE if reachable
  if (enableLanRelay && options.remoteEndpointHost && relayPort > 0 && relayToken) {
    const hostLiteral = options.remoteEndpointHost.includes(':')
      ? `[${options.remoteEndpointHost}]`
      : options.remoteEndpointHost
    const candidateUrl = `http://${hostLiteral}:${relayPort}`
    try {
      const ping = await fetch(`${candidateUrl}/_bridge/ping`, {
        headers: { 'X-Evolve-Relay-Token': relayToken },
        signal: AbortSignal.timeout(1_800),
      })
      if (ping.ok) {
        const pingData = (await ping.json()) as { ok?: boolean }
        if (pingData && pingData.ok === true) {
          lanRelayUrl = candidateUrl
          options.log?.(`Upgraded remote Evolve bridge to LAN direct relay (${candidateUrl})`)
        }
      }
    } catch {
      options.log?.(`LAN relay probe unreachable (${candidateUrl}); using Orca terminal frame relay fallback`)
    }
  }

  if (parked && !lanRelayUrl) return spawnOrcaTerminalBridgeBackend(options)
  const transport: RemoteTransportKind = lanRelayUrl ? 'lan-relay' : 'terminal-relay'

  const dispatchFrames = (frames: AssembledBridgeFrame[]) => {
    for (const f of frames) {
      if (f.prefix === 'EVR') {
        const waiter = pendingRpc.get(f.id)
        if (waiter) {
          pendingRpc.delete(f.id)
          clearTimeout(waiter.timer)
          const body = f.payload as { ok?: boolean; result?: unknown; error?: string }
          if (body && body.ok === true) {
            waiter.resolve(body.result)
          } else {
            waiter.reject(new Error(body?.error || 'Remote bridge RPC error'))
          }
        }
      } else if (f.prefix === 'EVE' && eventCallback) {
        const ev = f.payload as { event?: string; data?: unknown }
        if (ev && (ev.event === 'agent' || ev.event === 'mutation')) {
          eventCallback(ev.event, ev.data)
        }
      } else if (f.prefix === 'EVB' && f.id === 'ERR') {
        const msg =
          f.payload && typeof f.payload === 'object' && 'error' in f.payload
            ? String((f.payload as { error?: unknown }).error ?? 'Remote bridge stopped')
            : 'Remote bridge stopped'
        bridgeExited(msg)
      }
    }
  }

  const schedulePoll = (delayMs: number) => {
    if (stopped || pollTimer) return
    pollTimer = setTimeout(() => {
      pollTimer = null
      if (stopped || pollInFlight) return
      pollInFlight = true
      void readDelta()
        .then(({ frames, status }) => {
          dispatchFrames(frames)
          if (status === 'exited' || status === 'closed') bridgeExited('Remote Evolve bridge terminal exited.')
        })
        .catch(() => {
          // retry on next cycle
        })
        .finally(() => {
          pollInFlight = false
          if (!stopped && (pendingRpc.size > 0 || eventCallback !== null)) {
            schedulePoll(pendingRpc.size > 0 ? 180 : 1_800)
          }
        })
    }, delayMs)
  }

  let rpcSeq = 0
  const sendTerminalRpc = <T = unknown>(payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> => {
    if (stopped) return Promise.reject(new Error('Remote bridge is closed'))
    if (signal?.aborted) return Promise.reject(new Error('Request aborted'))
    const id = `r${++rpcSeq}_${randomBytes(3).toString('hex')}`
    // Input goes directly to stdin. Only output frames need to fit 80-column terminal reads.
    const frames = encodeBridgeFrames('EVQ', id, payload, payload.type === 'integration' ? 2048 : 56)

    return new Promise<T>((resolveRpc, rejectRpc) => {
      const onAbort = () => {
        const w = pendingRpc.get(id)
        if (w) {
          pendingRpc.delete(id)
          clearTimeout(w.timer)
          rejectRpc(new Error('Request aborted'))
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        pendingRpc.delete(id)
        signal?.removeEventListener('abort', onAbort)
        rejectRpc(new Error(`Timed out waiting for remote bridge response (${Math.round(timeoutMs / 1000)}s)`))
      }, timeoutMs)

      pendingRpc.set(id, {
        resolve: (val) => {
          signal?.removeEventListener('abort', onAbort)
          resolveRpc(val as T)
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort)
          rejectRpc(err)
        },
        timer,
      })

      sendQueue = sendQueue
        .then(async () => {
          for (const frame of frames) {
            if (!pendingRpc.has(id)) return
            if (stopped) throw new Error('Remote bridge closed')
            const sendRes = await options.runOrcaCli(
              [
                'terminal',
                'send',
                '--environment',
                options.environmentId,
                '--terminal',
                terminalHandle,
                '--text',
                frame,
                '--enter',
                '--json',
              ],
              12_000,
            )
            if (sendRes.exitCode !== 0) {
              if (terminalGone(sendRes)) return bridgeExited('Remote Evolve bridge terminal closed.')
              throw new Error(sendRes.stderr.trim() || 'Failed to send frame to remote bridge terminal')
            }
          }
          schedulePoll(120)
        })
        .catch((err) => {
          const w = pendingRpc.get(id)
          if (w) {
            pendingRpc.delete(id)
            clearTimeout(w.timer)
            signal?.removeEventListener('abort', onAbort)
            rejectRpc(err instanceof Error ? err : new Error(String(err)))
          }
        })
    })
  }

  const callLanBridge = async <T = unknown>(
    endpoint: string,
    body: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<T> => {
    const signals = [AbortSignal.timeout(timeoutMs)]
    if (signal) signals.push(signal)
    const res = await fetch(`${lanRelayUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Evolve-Relay-Token': relayToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any(signals),
    })
    const parsed = (await res.json()) as T & { error?: string }
    if (!res.ok) {
      throw new Error(parsed?.error || `Remote bridge HTTP ${res.status}`)
    }
    return parsed
  }

  async function encryptedCall<T>(payload: Record<string, unknown>, timeoutMs: number): Promise<T> {
    if (stopped) throw new Error('Remote bridge is closed')
    // Never retry a possibly applied write on the terminal after a LAN error.
    const seq = ++lease.sequence
    const iv = Buffer.alloc(12)
    iv.writeUIntBE(seq, 4, 6)
    const cipher = createCipheriv('aes-256-gcm', projectKey, iv)
    const input = JSON.stringify(payload)
    const data = Buffer.concat([cipher.update(input), cipher.final(), cipher.getAuthTag()]).toString('base64')
    const reply = await callLanBridge<{ data: string }>('/_bridge/integration', { seq, data }, timeoutMs)
    const bytes = Buffer.from(reply.data, 'base64')
    iv[0] = 1
    const decipher = createDecipheriv('aes-256-gcm', projectKey, iv, { authTagLength: 16 })
    decipher.setAuthTag(bytes.subarray(-16))
    const body = Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()])
    const decoded = JSON.parse(body.toString('utf8')) as { result: T } | { error: string }
    if ('error' in decoded) throw new Error(decoded.error)
    return decoded.result
  }

  const renew = async () => {
    try {
      const reply = await encryptedCall<{ active: boolean }>({ type: 'lease' }, 3_000)
      return reply.active
    } catch { return false }
  }
  if (lanRelayUrl && readyPayload.background && projectKey.length === 32) {
    if (await renew()) {
      // Some terminal hosts terminate the entire process tree. Confirm the
      // independent service after closing, and fall back only once if needed.
      if (!parked) {
        await encryptedCall<boolean>({ type: 'release' }, 3000).catch(() => false)
        if (!(await closeTerminal())) options.log?.('Could not close the LAN launcher tab')
      }
      if (!parked && !(await renew())) {
        options.log?.('Background relay stopped with the launcher; using terminal relay')
        return spawnOrcaTerminalBridgeBackend({ ...options, remoteEndpointHost: null })
      }
      handedOff = true
      heartbeat = setInterval(() => {
        void renew().then(alive => {
          if (!alive && !stopped) bridgeExited('Remote LAN bridge is unavailable.')
        })
      }, 60_000)
      heartbeat.unref()
    } else if (parked) {
      return spawnOrcaTerminalBridgeBackend(options)
    }
  }

  const client: RemoteBackendClient = {
    transport,
    hostKey: options.hostKey,
    root: readyPayload.root ?? options.root,
    url: lanRelayUrl,
    token: relayToken,
    relayToken,
    version: readyPayload.version ?? null,
    apiVersion: readyPayload.apiVersion ?? 1,
    capabilities: Array.isArray(readyPayload.capabilities) ? readyPayload.capabilities : [],
    platform: readyPayload.platform ?? null,
    environmentId: options.environmentId,
    bridgeCached: Boolean(readyPayload.bridgeCached ?? !needScriptUpload),
    bridgePath: readyPayload.bridgePath ?? null,
    bridgeClientId: readyPayload.clientId ?? clientIdentity.clientId,
    async request(input) {
      if (lanRelayUrl) {
        const res = await fetch(`${lanRelayUrl}${input.path}${input.queryString}`, {
          method: input.method,
          headers: {
            'X-Evolve-Relay-Token': relayToken,
            ...(input.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(input.method === 'POST' ? { body: JSON.stringify(input.body ?? {}) } : {}),
          signal: AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]),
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
        return { status: res.status, data }
      }
      return sendTerminalRpc<{ status: number; data: unknown }>(
        {
          type: 'http',
          method: input.method,
          path: input.path,
          qs: input.queryString,
          ...(input.method === 'POST' ? { body: input.body ?? {} } : {}),
          timeoutMs: input.timeoutMs,
        },
        input.timeoutMs + 8_000,
        input.signal,
      )
    },
    async checkAlive() {
      if (stopped) return false
      if (lanRelayUrl) {
        try {
          const res = await fetch(`${lanRelayUrl}/_bridge/ping`, {
            headers: { 'X-Evolve-Relay-Token': relayToken }, signal: AbortSignal.timeout(2_000),
          })
          if (!res.ok) return false
          const data = await res.json() as { ok?: boolean }
          return data?.ok === true
        } catch { return false }
      }
      try {
        const result = await sendTerminalRpc<{ alive?: boolean }>({ type: 'health' }, 4_000)
        return result?.alive === true
      } catch { return false }
    },
    async remoteIntegration(request) {
      if (stopped) throw new Error('Remote bridge is closed')
      if (!lanRelayUrl || projectKey.length !== 32) {
        return sendTerminalRpc<RemoteIntegrationResponse>({ type: 'integration', root: client.root, request }, 40_000)
      }
      // Request and response use distinct nonces, both bound to this call.
      return encryptedCall<RemoteIntegrationResponse>({ root: client.root, request }, 40_000)
    },
    async selectWorkspace(root: string) {
      if (handedOff) {
        await encryptedCall({ type: 'select', root }, 12_000)
      } else if (lanRelayUrl) {
        const { status, data } = await client.request({
          method: 'POST', path: '/api/v1/workspaces/select', queryString: '', body: { root },
          signal: AbortSignal.timeout(6_000), timeoutMs: 6_000,
        })
        if (status < 200 || status >= 300 || (data as { ok?: boolean } | null)?.ok === false) {
          throw buildWorkspaceSelectionError(status, data, true)
        }
      } else {
        await sendTerminalRpc({ type: 'select', root }, 12_000)
      }
      client.root = root
    },
    async runCli(input) {
      const res = lanRelayUrl
        ? await callLanBridge<BridgeCliExecResult>(
            '/_bridge/cli',
            { args: input.args, cwd: input.cwd ?? client.root, timeoutMs: input.timeoutMs },
            input.timeoutMs + 10_000,
            input.signal,
          )
        : await sendTerminalRpc<BridgeCliExecResult>(
            { type: 'cli', args: input.args, cwd: input.cwd ?? client.root, timeoutMs: input.timeoutMs },
            input.timeoutMs + 15_000,
            input.signal,
          )
      if (res.stdout) input.onStdout?.(res.stdout)
      if (res.stderr) input.onStderr?.(res.stderr)
      return res
    },
    async writeApiKey(input) {
      if (handedOff) {
        await encryptedCall({ ...input, type: 'writeApiKey' }, 15_000)
        return
      }
      await sendTerminalRpc({ type: 'writeApiKey', ...input }, 15_000)
    },
    async readConfig(root: string) {
      if (handedOff) {
        return encryptedCall<{ project: Record<string, unknown>; global: Record<string, unknown> }>(
          { type: 'readConfig', root }, 12_000,
        )
      }
      return sendTerminalRpc<{ project: Record<string, unknown>; global: Record<string, unknown> }>(
        { type: 'readConfig', root },
        12_000,
      )
    },
    async writePreview(input) {
      if (lanRelayUrl) {
        return callLanBridge<{ ok: boolean; error?: string }>('/_bridge/write-preview', input, 10_000)
      }
      return sendTerminalRpc<{ ok: boolean; error?: string }>({ type: 'writePreview', ...input }, 12_000)
    },
    async readFile(input) {
      if (lanRelayUrl) {
        return callLanBridge<BridgeReadFileResult>('/_bridge/read-file', input, 10_000)
      }
      return sendTerminalRpc<BridgeReadFileResult>({ type: 'readFile', ...input }, 12_000)
    },
    startEventStream(onEvent) {
      if (lanRelayUrl) {
        return startHttpSseLoop(
          `${lanRelayUrl}/api/v1/events`,
          { 'X-Evolve-Relay-Token': relayToken },
          onEvent,
        )
      }
      eventCallback = onEvent
      void sendTerminalRpc({ type: 'enableEvents', enabled: true }, 10_000).catch(() => undefined)
      schedulePoll(1_500)
      return () => {
        eventCallback = null
        if (pollTimer && pendingRpc.size === 0) {
          clearTimeout(pollTimer)
          pollTimer = null
        }
      }
    },
    onUnexpectedExit(listener) {
      exitListener = listener
    },
    async stop() {
      if (stopped) return
      stopped = true
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
      eventCallback = null
      for (const [id, waiter] of pendingRpc.entries()) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('Remote bridge stopped'))
        pendingRpc.delete(id)
      }
      clearInterval(heartbeat)
      if (handedOff && !terminalHandle) {
        lease.ready = { ...lease.ready, root: client.root }
        clearTimeout(parkedRelays.get(reuseKey)?.expiry)
        parkedRelays.set(reuseKey, lease)
        lease.expiry = setTimeout(() => parkedRelays.delete(reuseKey), 300_000)
        lease.expiry.unref()
      }
      await closeTerminal()
    },
  }
  if (parked) {
    // Reconfirm even the last root: a previous selection may have timed out after being applied.
    try {
      await client.selectWorkspace(options.root)
    } catch (err) {
      await client.stop()
      throw err
    }
  }
  return client
}
