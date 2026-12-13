import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ReadRichAssetInput, ReadRichAssetResponse } from './protocol'

export const RICH_CHUNK_BYTES = 384 * 1024
export const RICH_PREVIEW_BYTES = 128 * 1024
export const RICH_RASTER_BYTES = 5 * 1024 * 1024
export const RICH_TEXT_BYTES = 256 * 1024

const EXTENSIONS: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.txt': 'text/plain',
}
const PNG = Buffer.from('\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR', 'latin1')
const SVG_OPEN = /^\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s/>])/i
const SVG_CLOSE = /(?:\/>|<\/svg\s*>)\s*$/i
const UTF8 = new TextDecoder('utf-8', { fatal: true })
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const NETWORK_PATH = /^[\\/]{2}/

export function isRasterMime(mime: string): boolean {
  return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp'
}

export function isRichImageMime(mime: string): boolean {
  return isRasterMime(mime) || mime === 'image/svg+xml'
}

export function matchesRasterMime(mime: string, data: Buffer, total = data.length): boolean {
  if (mime === 'image/png') {
    return total >= 45 && data.length >= 24 && data.subarray(0, 16).equals(PNG)
      && data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0
  }
  if (mime === 'image/jpeg') return total >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
  return mime === 'image/webp' && data.length >= 16 && data.toString('ascii', 0, 4) === 'RIFF'
    && data.readUInt32LE(4) + 8 === total && data.toString('ascii', 8, 12) === 'WEBP'
    && ['VP8 ', 'VP8L', 'VP8X'].includes(data.toString('ascii', 12, 16))
}

function matchesTextMime(mime: string, data: Buffer): boolean {
  let text: string
  try { text = UTF8.decode(data) } catch { return false }
  if (!text.trim() || CONTROL.test(text)) return false
  if (mime !== 'image/svg+xml') return mime === 'text/plain' || mime === 'text/markdown'
  return /^\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s/>])[^>]*(?:\/>\s*$|>[\s\S]*<\/svg\s*>\s*$)/i.test(text)
}

export function richAssetLimit(mime: string): number {
  return isRasterMime(mime) ? RICH_RASTER_BYTES : RICH_TEXT_BYTES
}

function isWithin(root: string, path: string): boolean {
  const fromRoot = relative(root, path)
  return Boolean(fromRoot && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot))
}

function localPath(input: unknown): string | null {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096) return null
  let path = input.trim().split(/[?#]/, 1)[0]
  if (/^file:/i.test(path)) {
    // Only explicit local file URLs; disallow hostnames and encoded separators.
    if (!/^file:\/\/\/[^/\\]/i.test(path)) return null
    const url = new URL(path)
    if (url.hostname) return null
    path = fileURLToPath(url)
  } else {
    path = decodeURIComponent(path)
  }
  if (!path || /[\x00-\x1f]/.test(path) || NETWORK_PATH.test(path)) return null
  const drive = process.platform === 'win32' && /^[a-z]:[\\/]/i.test(path)
  if (path.slice(drive ? 2 : 0).includes(':')) return null // URI schemes, drive-relative paths and NTFS streams.
  const normalized = path.replace(/[\\/]/g, sep)
  if (process.platform === 'win32' && normalized.split(sep).some(part => part !== '.' && part !== '..' && /[. ]$/.test(part))) return null
  return normalized
}

// Walk without following symlinks/junctions. In particular, do not realpath a
// workspace link whose target could be a network share. The host supplies root.
function plainWorkspacePath(root: string, path: string): BigIntStats | null {
  if (!isWithin(root, path)) return null
  const parts = relative(root, path).split(sep)
  let current = root
  for (let i = 0; i < parts.length; i++) {
    current = resolve(current, parts[i])
    const st = lstatSync(current, { bigint: true })
    if (i === parts.length - 1) return st.isFile() && st.nlink === 1n ? st : null
    if (!st.isDirectory()) return null
  }
  return null
}

function assetStatRevision(stat: BigIntStats): string {
  return createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.birthtimeNs}`).digest('hex')
}

type ChunkRequest = Pick<ReadRichAssetInput, 'offset' | 'revision' | 'preview'>

// OMP and the plugin worker may use different JS runtimes. Authenticate bytes
// with per-chunk digests, not with producer-side filesystem stats.
export function readAssetFile(
  root: string, path: string, mime: string, request: ChunkRequest, expected?: { bytes: number; chunks: string[] },
): ReadRichAssetResponse {
  const offset = request.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0) return { ok: false, reason: 'unsupported' }
  if ((offset > 0 || request.revision !== undefined) && !/^[a-f0-9]{64}$/.test(request.revision ?? '')) {
    return { ok: false, reason: 'changed' }
  }
  const unavailable = { ok: false, reason: request.revision ? 'changed' : 'unavailable' } as const
  let fd: number | undefined
  try {
    const before = plainWorkspacePath(root, path)
    if (!before || !isWithin(root, realpathSync(path))) return unavailable
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    const stat = fstatSync(fd, { bigint: true })
    const revision = assetStatRevision(stat)
    const unchanged = () => {
      const current = plainWorkspacePath(root, path)
      return current && isWithin(root, realpathSync(path)) && assetStatRevision(current) === revision
        && assetStatRevision(fstatSync(fd!, { bigint: true })) === revision
    }
    if (assetStatRevision(before) !== revision || !unchanged()) return unavailable
    if ((request.revision !== undefined && request.revision !== revision) || (expected && BigInt(expected.bytes) !== stat.size)) {
      return { ok: false, reason: 'changed' }
    }
    if (stat.size <= 0n || stat.size > BigInt(richAssetLimit(mime))) return { ok: false, reason: 'unsupported' }
    const total = Number(stat.size)
    if (offset >= total || offset % RICH_CHUNK_BYTES !== 0) return { ok: false, reason: 'unsupported' }
    const raster = isRasterMime(mime)
    const tooLargeForPreview = mime.startsWith('image/') && request.preview === true && total > RICH_PREVIEW_BYTES
    const read = (position: number, count: number): Buffer | null => {
      const bytes = Buffer.allocUnsafe(count)
      let n = 0
      while (n < count) {
        const size = readSync(fd!, bytes, n, count - n, position + n)
        if (!size) return null
        n += size
      }
      return bytes
    }
    if (tooLargeForPreview && mime === 'image/svg+xml') {
      // Check the SVG envelope without fetching the potentially large body.
      const head = read(0, 4096)
      const tail = read(total - 4096, 4096)
      if (!head || !tail || !unchanged()) return { ok: false, reason: 'changed' }
      return SVG_OPEN.test(head.toString('utf8')) && SVG_CLOSE.test(tail.toString('utf8'))
        ? { ok: false, reason: 'large' }
        : { ok: false, reason: 'unsupported' }
    }
    const data = raster && (offset || tooLargeForPreview)
      ? read(0, Math.min(total, 32))
      : read(0, Math.min(total, RICH_CHUNK_BYTES))
    if (!data || !unchanged()) return { ok: false, reason: 'changed' }
    if (tooLargeForPreview) return raster && matchesRasterMime(mime, data, total)
      ? { ok: false, reason: 'large' } : { ok: false, reason: 'unsupported' }
    const chunk = raster && offset ? read(offset, Math.min(RICH_CHUNK_BYTES, total - offset)) : data.subarray(offset)
    if (!chunk || (raster && offset && !unchanged())) return { ok: false, reason: 'changed' }
    if (expected && createHash('sha256').update(chunk).digest('hex') !== expected.chunks[offset / RICH_CHUNK_BYTES]) {
      return { ok: false, reason: 'changed' }
    }
    if (!(raster ? matchesRasterMime(mime, data, total) : matchesTextMime(mime, data))) {
      return { ok: false, reason: 'unsupported' }
    }
    return { ok: true, mime, data: chunk.toString('base64'), total, revision }
  } catch {
    return unavailable
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function readWorkspaceRichAsset(
  workspace: string, source: Extract<ReadRichAssetInput['source'], { kind: 'file' }>, request: ChunkRequest,
): ReadRichAssetResponse {
  try {
    if (!isAbsolute(workspace) || NETWORK_PATH.test(workspace)) return { ok: false, reason: 'unavailable' }
    const path = localPath(source.path)
    const doc = source.basePath ? localPath(source.basePath) : null
    if (!path || (source.basePath && !doc)) return { ok: false, reason: 'unavailable' }
    const originalRoot = resolve(workspace)
    const root = realpathSync(originalRoot)
    if (NETWORK_PATH.test(root)) return { ok: false, reason: 'unavailable' }
    const base = doc ? resolve(originalRoot, doc) : null
    if (base && !isWithin(originalRoot, base) && !isWithin(root, base)) return { ok: false, reason: 'unavailable' }
    const candidate = resolve(base ? dirname(base) : originalRoot, path)
    const absolute = isWithin(originalRoot, candidate) ? resolve(root, relative(originalRoot, candidate)) : candidate
    if (!isWithin(root, absolute)) return { ok: false, reason: 'unavailable' }
    const mime = EXTENSIONS[extname(absolute).toLowerCase()]
    return mime ? readAssetFile(root, absolute, mime, request) : { ok: false, reason: 'unsupported' }
  } catch {
    return { ok: false, reason: request.revision ? 'changed' : 'unavailable' }
  }
}
