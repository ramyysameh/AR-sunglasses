import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { brotliDecompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const simd = vi.hoisted(() => ({ supported: true }))
vi.mock('@mediapipe/tasks-vision', () => ({ FilesetResolver: { isSimdSupported: async () => simd.supported } }))

const { createTrackerFiles, TRACKER_VERSION } = await import('../../src/tracking/trackerFiles.js')

const root = new URL('../../', import.meta.url)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sha = (path) => hash(readFileSync(new URL(path, root)))
const WASM = [0, 97, 115, 109]
const file = (url, bytes) => new Response(new Uint8Array(url.includes('.wasm') ? WASM : bytes))
const own = (url) => url.startsWith(`/tracker/${TRACKER_VERSION}/`)
let answer

beforeEach(() => {
  simd.supported = true
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  answer = (url) => file(url, [1, 2])
  vi.stubGlobal('fetch', vi.fn(async (url) => answer(url)))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function settle(files) {
  const outcome = files.load().then((value) => ({ value }), (error) => ({ error }))
  await vi.runAllTimersAsync()
  return outcome
}
const asked = () => fetch.mock.calls.map(([url]) => url)

describe('tracker files', () => {
  it('come from our own server, all three at once', async () => {
    const { value } = await settle(createTrackerFiles())
    expect(asked()).toHaveLength(3)
    expect(asked().every(own)).toBe(true)
    expect([...value.model]).toEqual([1, 2])
    expect(value.fileset.wasmLoaderPath).toMatch(/^blob:/)
    expect(value.fileset.wasmBinaryPath).toMatch(/^blob:/)
  })

  it('come from the public copies when our server does not have them', async () => {
    answer = (url) => (own(url) ? new Response('', { status: 404 }) : file(url, [9]))
    const { value } = await settle(createTrackerFiles())
    expect([...value.model]).toEqual([9])
  })

  it('take the plain program where the smaller copy does not arrive unpacked', async () => {
    answer = (url) => (url.endsWith('.wasm.br') ? new Response(new Uint8Array([91, 7, 7, 7])) : file(url, [1]))
    await settle(createTrackerFiles())
    const wasm = asked().filter((url) => url.includes('.wasm'))
    expect(wasm.map((url) => url.split('/').pop())).toEqual(['vision_wasm_internal.wasm.br', 'vision_wasm_internal.wasm'])
    expect(wasm.every(own)).toBe(true)
  })

  it('are sent by our host the way the engine expects them', () => {
    const { headers } = JSON.parse(readFileSync(new URL('apps/shopify-app/vercel.json', root)))
    const rule = headers.find(({ source }) => source.endsWith('br'))
    expect(new RegExp(`^${rule.source}$`).test(`/tryon/tracker/${TRACKER_VERSION}/vision_wasm_internal.wasm.br`)).toBe(true)
    expect(rule.headers).toContainEqual({ key: 'Content-Encoding', value: 'br' })
  })

  it('are downloaded once, however often a tracker is started', async () => {
    const files = createTrackerFiles()
    await settle(files)
    await settle(files)
    expect(asked()).toHaveLength(3)
  })

  it('fail with a message the shopper can act on, and are asked for again next time', async () => {
    const files = createTrackerFiles()
    answer = () => new Response('', { status: 503 })
    const { error } = await settle(files)
    expect(error).toMatchObject({ reason: 'tracker-download', recoverable: true })
    expect(error.message).toMatch(/connection/)

    answer = (url) => file(url, [3])
    expect([...(await settle(files)).value.model]).toEqual([3])
  })

  it('fall back to the public slower build on phones without SIMD, which we do not host', async () => {
    simd.supported = false
    await settle(createTrackerFiles())
    const wasm = asked().filter((url) => url.includes('vision_wasm'))
    expect(wasm).toHaveLength(2)
    expect(wasm.every((url) => url.includes('_nosimd_') && url.startsWith('https://cdn.jsdelivr.net/'))).toBe(true)
  })

  it('match the installed tracker library exactly', () => {
    const lib = 'node_modules/@mediapipe/tasks-vision/'
    expect(JSON.parse(readFileSync(new URL(`${lib}package.json`, root))).version).toBe(TRACKER_VERSION)
    for (const file of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
      expect(sha(`public/tracker/${TRACKER_VERSION}/${file}`)).toBe(sha(`${lib}wasm/${file}`))
    }
    expect(hash(brotliDecompressSync(readFileSync(new URL(`public/tracker/${TRACKER_VERSION}/vision_wasm_internal.wasm.br`, root)))))
      .toBe(sha(`${lib}wasm/vision_wasm_internal.wasm`))
    // Google's 64184e22... face_landmarker.task after scripts/prepare-tracker-files.mjs.
    expect(sha(`public/tracker/${TRACKER_VERSION}/face_tracker.task`))
      .toBe('4edf2c158cd43791dbe44e172fc19888b83f280c11f6d84489d92a24e66c6a82')
  })
})
