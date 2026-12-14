import { ensureProjectPluginGitignore } from '../project-ignore.mjs'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { OmpBridgeInstallResponse, OmpBridgeSendResponse, OmpBridgeSession, OmpTarget, ReadRichAssetInput, ReadRichAssetResponse } from '../protocol'
import { isRichImageMime, readAssetFile, richAssetLimit, RICH_CHUNK_BYTES } from '../media'
import * as ompAsset from './asset'
import * as piAsset from './pi-asset'

type Provider = 'omp' | 'pi'
// Keep the managed-file marker stable for upgrades, but do not mistake a
// still-running pre-media extension for the newly installed version.
const SNAPSHOT_VERSION = 2
const FILENAME = 'evolve-studio-bridge.js'
const MAX_BYTES = 64 * 1024
const MAX_THINKING_BLOCKS = 8
const MAX_THINKING_CHARS = 1200
const LIVE_MS = 18_000
const RETAIN_MS = 10 * 60_000
const ASSET_TTL = 10 * 60_000
const ID = /^[a-zA-Z0-9._:@/-]{1,256}$/
const NONCE = /^[a-f0-9]{32}$/
const digest = (text: string, size = 40) => createHash('sha256').update(text).digest('hex').slice(0, size)
const mac = (value: object, token: string) => createHmac('sha256', token).update(JSON.stringify(value)).digest('hex')

function location(root: string, provider: Provider = 'omp') {
  if (provider !== 'omp' && provider !== 'pi') throw new Error('Unknown terminal provider.')
  const real = realpathSync(root)
  const path = real.replace(/\\/g, '/')
  const workspace = process.platform === 'win32' ? path.toLowerCase() : path
  const dir = resolve(homedir(), '.evolve', `orca-${provider}-bridge`, digest(workspace, 32))
  return { real, workspace, dir, tokenFile: resolve(dir, 'token') }
}

function localAssetDescriptor(value: unknown, now: number) {
  const item = value as Record<string, unknown> | null | undefined
  if (!item || typeof item.id !== 'string' || !NONCE.test(item.id) || typeof item.mime !== 'string'
    || typeof item.expiresAt !== 'number' || !Number.isFinite(item.expiresAt)
    || item.expiresAt <= now || item.expiresAt > now + ASSET_TTL) return null
  return { id: item.id, mime: item.mime }
}

function readToken(file: string): string | null {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (stat.isFile() && stat.size <= 68) {
    const token = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(token)) return token
  }
  throw new Error('Invalid local bridge token. Check the bridge directory in your user profile.')
}

// Reject links before creating either directory. A project must not redirect installation.
function extension(root: string, provider: Provider = 'omp') {
  const info = location(root, provider)
  const asset = provider === 'pi' ? piAsset : ompAsset
  const marker = `// Evolve Studio local ${provider === 'pi' ? 'Pi' : 'OMP'} bridge v1\n`
  let folder = info.real
  for (const part of [`.${provider}`, 'extensions']) {
    folder = resolve(folder, part)
    const stat = lstatSync(folder, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) throw new Error(`Expected a regular project .${provider}/extensions directory. Check for links or files.`)
  }
  const file = resolve(folder, FILENAME)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  let installed = false
  let needsUpdate = false
  if (stat) {
    const existing = stat.isFile() && stat.size <= MAX_BYTES ? readFileSync(file, 'utf8') : ''
    if (!existing.startsWith(marker)) throw new Error(`The existing .${provider}/extensions/${FILENAME} is not managed by Evolve Studio. Nothing was overwritten.`)
    needsUpdate = digest(existing, 64) !== asset.bridgeHash
    installed = Boolean(readToken(info.tokenFile))
  }
  return { ...info, folder, file, asset, marker, exists: Boolean(stat), installed, needsUpdate }
}

export function inspectOmpBridgeInstall(root: string, provider?: Provider): OmpBridgeInstallResponse {
  try {
    const { installed, needsUpdate } = extension(root, provider)
    return { installed, needsUpdate }
  } catch (error) {
    return { installed: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// Publish a complete file or nothing. A concurrent first writer always wins.
function publish(file: string, data: string, replace = false) {
  const tmp = `${file}.tmp-${randomBytes(8).toString('hex')}`
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 })
    if (replace) renameSync(tmp, file)
    else linkSync(tmp, file)
  } finally {
    try { unlinkSync(tmp) } catch { /* Already renamed. */ }
  }
}

export function installOmpBridge(root: string, provider?: Provider): OmpBridgeInstallResponse {
  try {
    const info = extension(root, provider)
    ensureProjectPluginGitignore(info.real, provider ?? 'omp')
    if (info.installed && !info.needsUpdate) return { installed: true, alreadyInstalled: true }
    const source = gunzipSync(Buffer.from(info.asset.bridgeGzip, 'base64'), { maxOutputLength: MAX_BYTES }).toString('utf8')
    if (!source.startsWith(info.marker) || digest(source, 64) !== info.asset.bridgeHash) throw new Error('Invalid extension. Reinstall Evolve Studio.')
    mkdirSync(info.dir, { recursive: true, mode: 0o700 })
    if (!readToken(info.tokenFile)) publish(info.tokenFile, randomBytes(32).toString('hex'))
    if (!info.exists || info.needsUpdate) {
      mkdirSync(info.folder, { recursive: true, mode: 0o700 })
      publish(info.file, source, info.exists)
    }
    return { installed: true, updated: info.needsUpdate }
  } catch (error) {
    return { installed: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// Keep user-level data and unrelated project extensions intact.
export function uninstallOmpBridge(root: string, provider?: Provider): OmpBridgeInstallResponse {
  try {
    const info = extension(root, provider)
    if (info.exists) unlinkSync(info.file)
    return { installed: false }
  } catch (error) {
    return { installed: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function readRecord(file: string, token: string): Record<string, unknown> | null {
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > MAX_BYTES) return null
    const { signature, ...data } = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return null
    return timingSafeEqual(Buffer.from(signature), Buffer.from(mac(data, token))) ? data : null
  } catch { return null }
}

function targetFile({ bridgeId, sessionId }: OmpTarget) {
  return digest(JSON.stringify([bridgeId, sessionId])) + '.json'
}

function sameTarget(session: { bridgeId?: unknown; sessionId?: unknown; agentId?: unknown }, target: OmpTarget) {
  return session.bridgeId === target.bridgeId && session.sessionId === target.sessionId && session.agentId === target.agentId
}

function readSession(file: string, workspace: string, token: string, selected?: OmpTarget): OmpBridgeSession | null {
  const data = readRecord(file, token)
  if (!data || data.version !== SNAPSHOT_VERSION || data.workspace !== workspace || typeof data.heartbeatAt !== 'number') return null
  const { bridgeId, sessionId, agentId, kind, state, updatedAt } = data
  if (typeof bridgeId !== 'string' || !NONCE.test(bridgeId) || typeof sessionId !== 'string' || !ID.test(sessionId)
    || typeof agentId !== 'string' || !ID.test(agentId) || typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)
    || (kind !== 'main' && kind !== 'sub') || (state !== 'idle' && state !== 'running' && state !== 'parked'
      && state !== 'waiting' && state !== 'blocked')) return null
  const now = Date.now()
  const age = now - data.heartbeatAt
  if (age < -5000 || age > RETAIN_MS) return null
  const parked = state === 'parked' || age > LIVE_MS
  const messages: OmpBridgeSession['messages'] = []
  const expanded = selected && sameTarget(data, selected)
  if (Array.isArray(data.messages)) {
    let outputThumbnails = 0
    for (let i = data.messages.length - 1; i >= 0 && messages.length < 8; --i) {
      const item = data.messages[i]
      if (typeof item?.text !== 'string' || (item.role !== 'assistant' && item.role !== 'toolResult'
        && !(expanded && item.role === 'user'))) continue
      if (!expanded && (item.role === 'toolResult' ? messages.length : !item.text && (parked || !item.images?.length))) continue
      const images: NonNullable<OmpBridgeSession['messages'][number]['images']> = []
      const rich = expanded && !parked && item.role !== 'toolResult' ? localAssetDescriptor(item.rich, now) : null
      if (!parked && Array.isArray(item.images)) {
        const limit = expanded ? 4 : item.role === 'toolResult' ? 1 : Math.max(0, 2 - outputThumbnails)
        for (const value of item.images.slice(0, limit)) {
          if (expanded && value?.previewOnly && (!item.truncated || rich)) continue
          const asset = localAssetDescriptor(value, now)
          if (asset && isRichImageMime(asset.mime)) images.push({ id: asset.id, mime: asset.mime })
        }
      }
      if (item.role === 'toolResult' && !images.length) continue
      let thinking: string[] | undefined
      let thinkingTruncated = expanded && item.role === 'assistant' && item.thinkingTruncated === true
      if (expanded && item.role === 'assistant' && Array.isArray(item.thinking)) {
        let remaining = MAX_THINKING_CHARS
        for (const block of item.thinking) {
          if (typeof block !== 'string' || !block.trim()) continue
          if (!remaining || thinking?.length === MAX_THINKING_BLOCKS) { thinkingTruncated = true; break }
          let end = Math.min(block.length, remaining)
          if (end < block.length) {
            thinkingTruncated = true
            if (/[\ud800-\udbff]/.test(block[end - 1])) end--
          }
          if (end) (thinking ??= []).push(block.slice(0, end))
          remaining -= end
        }
      }
      if (item.role === 'assistant' && !item.text && !images.length && rich?.mime !== 'text/markdown' && !thinking) continue
      messages.push({ role: item.role, text: item.role === 'toolResult' ? '' : item.text.slice(0, expanded ? 1200 : 240),
        ...(images.length ? { images } : {}), ...(rich?.mime === 'text/markdown' ? { richId: rich.id,
          ...(item.richTruncated === true ? { richTruncated: true } : {}) } : {}),
        ...(thinking ? { thinking } : {}), ...(thinkingTruncated ? { thinkingTruncated: true } : {}),
        ...(item.truncated === true || item.text.length > (expanded ? 1200 : 240) ? { truncated: true } : {}),
        ...(typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) ? { timestamp: item.timestamp } : {}) })
      outputThumbnails += images.length
      if (!expanded && item.role === 'assistant') break
    }
  }
  return {
    bridgeId, sessionId, agentId, kind, updatedAt, messages: messages.reverse(),
    agentName: typeof data.agentName === 'string' ? data.agentName.slice(0, 64) : agentId,
    parentBridgeId: typeof data.parentBridgeId === 'string' ? data.parentBridgeId : null,
    parentSessionId: typeof data.parentSessionId === 'string' ? data.parentSessionId : null,
    parentAgentId: typeof data.parentAgentId === 'string' ? data.parentAgentId : null,
    terminalHandle: typeof data.terminalHandle === 'string' && ID.test(data.terminalHandle) ? data.terminalHandle : null,
    canSend: !parked && state !== 'waiting' && data.canSend === true,
    state: parked ? 'parked' : state,
    ...(!parked && typeof data.currentTool === 'string' && data.currentTool ? { currentTool: data.currentTool.slice(0, 64) } : {}),
  }
}

// Only remove generated files in the per-workspace bridge store. Never scan transcript folders.
function recentFiles(folder: string, ttl: number) {
  const recent: { file: string; time: number }[] = []
  if (!existsSync(folder)) return recent
  const cutoff = Date.now() - ttl
  for (const name of readdirSync(folder)) {
    if (!/^[a-f0-9]{40}\.json(?:\.claim|\.tmp-[a-f0-9]{16})?$/.test(name)) continue
    const file = resolve(folder, name)
    try {
      const stat = lstatSync(file)
      if (!stat.isFile()) continue
      if (stat.mtimeMs < cutoff) unlinkSync(file)
      else if (name.endsWith('.json')) recent.push({ file, time: stat.mtimeMs })
    } catch { /* Concurrent delivery or expiry. */ }
  }
  return recent
}

export function listOmpBridgeSessions(root: string, selected?: OmpTarget, provider: Provider = 'omp'): OmpBridgeSession[] {
  const { workspace, dir, tokenFile } = location(root, provider)
  if ((selected?.provider ?? 'omp') !== provider) selected = undefined
  const token = readToken(tokenFile)
  if (!token) return []
  recentFiles(resolve(dir, 'requests'), 60_000)
  recentFiles(resolve(dir, 'receipts'), 60_000)
  const files = recentFiles(resolve(dir, 'sessions'), RETAIN_MS)
  files.sort((a, b) => b.time - a.time)
  const result: OmpBridgeSession[] = []
  for (const { file } of files.slice(0, 64)) {
    const session = readSession(file, workspace, token, selected)
    if (session) {
      if (provider === 'pi') session.provider = 'pi'
      result.push(session)
    }
  }
  return result
}

export function readOmpRichAsset(
  root: string, source: Extract<ReadRichAssetInput['source'], { kind: 'omp' }>,
  request: Pick<ReadRichAssetInput, 'offset' | 'revision' | 'preview'>,
): ReadRichAssetResponse {
  const unavailable = { ok: false, reason: 'unavailable' } as const
  const { target, id } = source
  if (typeof id !== 'string' || !NONCE.test(id) || typeof target?.bridgeId !== 'string' || !NONCE.test(target.bridgeId)
    || typeof target.sessionId !== 'string' || !ID.test(target.sessionId)
    || typeof target.agentId !== 'string' || !ID.test(target.agentId)) return unavailable
  try {
    if (/^[\\/]{2}/.test(root)) return unavailable
    const { workspace, dir, tokenFile } = location(root, target.provider)
    if (workspace.startsWith('//')) return unavailable
    const token = readToken(tokenFile)
    if (!token) return unavailable
    const snapshot = readRecord(resolve(dir, 'sessions', targetFile(target)), token)
    const now = Date.now()
    if (!snapshot || snapshot.version !== SNAPSHOT_VERSION || snapshot.workspace !== workspace || !sameTarget(snapshot, target)
      || snapshot.state === 'parked' || typeof snapshot.heartbeatAt !== 'number'
      || !(now - snapshot.heartbeatAt >= -5000 && now - snapshot.heartbeatAt <= LIVE_MS)
      || !Array.isArray(snapshot.messages)) return unavailable
    for (const row of snapshot.messages.slice(-8)) {
      if (typeof row?.text !== 'string' || (row.role !== 'assistant' && row.role !== 'user' && row.role !== 'toolResult')) continue
      const refs = Array.isArray(row.images) ? row.images.slice(0, 4) : []
      if (row.role !== 'toolResult' && row.rich) refs.push(row.rich)
      for (const value of refs) {
        const ref = localAssetDescriptor(value, now)
        if (!ref || ref.id !== id || (!isRichImageMime(ref.mime) && ref.mime !== 'text/markdown')) continue
        const mediaFile = `${digest(JSON.stringify([target.bridgeId, target.sessionId, id]))}.bin`
        const { bytes, chunks } = value as { bytes?: unknown; chunks?: unknown }
        if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > richAssetLimit(ref.mime)
          || !Array.isArray(chunks) || chunks.length !== Math.ceil(bytes / RICH_CHUNK_BYTES)
          || chunks.some(chunk => typeof chunk !== 'string' || !/^[a-f0-9]{64}$/.test(chunk))) return unavailable
        return readAssetFile(dir, resolve(dir, 'media', mediaFile), ref.mime, request, { bytes, chunks })
      }
    }
  } catch { /* Store or session unavailable. */ }
  return unavailable
}

export function queueOmpBridgeMessage(root: string, target: OmpTarget, text: string): OmpBridgeSendResponse {
  const message = typeof text === 'string' ? text.trim() : ''
  if (!message || message.length > 4000) return { queued: false, error: 'Enter 1–4000 characters.' }
  const { workspace, dir, tokenFile, installed, needsUpdate } = extension(root, target.provider)
  const token = installed && !needsUpdate && readToken(tokenFile)
  const name = targetFile(target)
  const session = token && readSession(resolve(dir, 'sessions', name), workspace, token)
  if (!token || !session || !session.canSend || !sameTarget(session, target)) {
    return { queued: false, error: 'This session is no longer connected. Refresh or resume it in the terminal.' }
  }
  const requestId = randomBytes(16).toString('hex')
  const command = {
    version: 1, id: requestId, workspace, targetBridgeId: session.bridgeId, targetSessionId: session.sessionId,
    targetAgentId: session.agentId, text: message, createdAt: Date.now(),
  }
  const folder = resolve(dir, 'requests')
  const file = resolve(folder, name)
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    if (existsSync(`${file}.claim`)) return { queued: false, pending: true }
    publish(file, JSON.stringify({ ...command, signature: mac(command, token) }))
    return { queued: true, requestId, pending: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { queued: false, pending: true }
    return { queued: false, error: 'Could not write to the local bridge directory.' }
  }
}

export function readOmpBridgeReceipt(root: string, target: OmpTarget, requestId: string) {
  if (typeof requestId !== 'string' || !NONCE.test(requestId)) return { found: false }
  const { workspace, dir, tokenFile } = location(root, target.provider)
  const token = readToken(tokenFile)
  if (!token) return { found: false }
  const file = resolve(dir, 'receipts', `${digest(requestId)}.json`)
  const receipt = readRecord(file, token)
  if (!receipt || receipt.id !== requestId || !sameTarget(receipt, target) || receipt.workspace !== workspace
    || typeof receipt.accepted !== 'boolean') return { found: false }
  try { unlinkSync(file) } catch { /* Expired concurrently. */ }
  return { found: true, accepted: receipt.accepted, ...(receipt.pending === true ? { pending: true } : {}) }
}
