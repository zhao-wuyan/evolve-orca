import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { assert, test } from 'orca/testing'

const media = readFileSync(new URL('./panel/core/media.js', import.meta.url), 'utf8')
const scope = { workspaceId: 'test', path: 'project' }
const source = { kind: 'file', path: 'preview.png' }
interface ReadInput { offset?: number, revision?: string, preview: boolean }
interface Asset { mime: string, data: string }

function renderer(request: (input: ReadInput) => unknown) {
  return runInNewContext(`${media}\n({ readRichAsset, validateRichImage });`, {
    window: { orca: { plugin: { request: (_rpc: string, input: ReadInput) => request(input) } } },
    atob, btoa, TextEncoder, TextDecoder,
  }) as {
    readRichAsset: (ref: typeof source | { kind: 'inline', src: string }, workspace: typeof scope | null,
      preview?: boolean, signal?: AbortSignal) => Promise<Asset>
    validateRichImage: (asset: Asset) => { width: number, height: number, src: string }
  }
}

const reply = (data: string, total: number, revision = 'one', mime = 'image/png') => ({
  ok: true, mime, data, total, revision,
})

// Chunk bytes split between the bytes of a UTF-8 scalar; independently decoding chunks as text corrupts it.
test('rich asset chunks join at original raw byte offsets', async () => {
  const raw = Buffer.from('ab文字')
  const { readRichAsset } = renderer(({ offset, revision }) => {
    if (offset === undefined) return reply(raw.subarray(0, 3).toString('base64'), raw.length, 'one', 'text/markdown')
    assert.equal(offset, 3)
    assert.equal(revision, 'one')
    return reply(raw.subarray(3).toString('base64'), raw.length, 'one', 'text/markdown')
  })
  const asset = await readRichAsset(source, scope)
  assert.equal(Buffer.from(asset.data, 'base64').toString('utf8'), 'ab文字')
})

test('rich asset refuses mixed revisions and unaligned non-final chunks', async () => {
  const changed = renderer(({ offset }) => offset ? reply('ZA==', 4, 'two') : reply('YWJj', 4))
  await assert.rejects(changed.readRichAsset(source, scope), /changed/)
  const padded = renderer(() => reply('YWI=', 4))
  await assert.rejects(padded.readRichAsset(source, scope), /unsupported/)
})

test('automatic rich reads never promote an oversized preview to a full transfer', async () => {
  let calls = 0
  const { readRichAsset } = renderer(() => {
    calls++
    return reply('YWJj', 128 * 1024 + 1)
  })
  await assert.rejects(readRichAsset(source, scope, true), /large/)
  assert.equal(calls, 1)
})

test('rich read abort after one RPC suppresses further chunk requests', async () => {
  let calls = 0
  const controller = new AbortController()
  const { readRichAsset } = renderer(() => {
    calls++
    return Promise.resolve().then(() => {
      controller.abort()
      return reply('YWJj', 6)
    })
  })
  await assert.rejects(readRichAsset(source, scope, false, controller.signal), /unavailable/)
  assert.equal(calls, 1)
})

test('raster bytes cannot spoof a supported MIME or exceed decoded dimension limits', () => {
  const { validateRichImage } = renderer(() => { throw new Error('unexpected RPC') })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwbPr2HwAFOgKpyNxwqgAAAABJRU5ErkJggg==', 'base64')
  const image = validateRichImage({ mime: 'image/png', data: png.toString('base64') })
  assert.equal(image.width, 1)
  assert.equal(image.height, 1)
  assert.throws(() => validateRichImage({ mime: 'image/jpeg', data: png.toString('base64') }), /unsupported/)
  png.writeUInt32BE(100000, 16)
  assert.throws(() => validateRichImage({ mime: 'image/png', data: png.toString('base64') }), /large/)
})

test('inline assets do not resolve remote URLs and accept UTF-8 SVG data URLs', async () => {
  const { readRichAsset } = renderer(() => { throw new Error('unexpected RPC') })
  await assert.rejects(readRichAsset({ kind: 'inline', src: 'https://example.invalid/picture.png' }, null), /unsupported/)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>中文</text></svg>'
  const asset = await readRichAsset({ kind: 'inline', src: `data:image/svg+xml,${encodeURIComponent(svg)}` }, null)
  assert.equal(Buffer.from(asset.data, 'base64').toString('utf8'), svg)
})
