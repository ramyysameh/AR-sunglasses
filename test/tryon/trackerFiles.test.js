import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const simd = vi.hoisted(() => ({ supported: true }))
vi.mock('@mediapipe/tasks-vision', () => ({ FilesetResolver: { isSimdSupported: async () => simd.supported } }))

const { createTrackerFiles, TRACKER_VERSION } = await import('../../src/tracking/trackerFiles.js')

const root = new URL('../../', import.meta.url)
const sha = (path) => createHash('sha256').update(readFileSync(new URL(path, root))).digest('hex')
const own = (url) => url.startsWith(`/tracker/${TRACKER_VERSION}/`)
let answer

beforeEach(() => {
  simd.supported = true
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  answer = () => new Response(new Uint8Array([1, 2]))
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
    answer = (url) => (own(url) ? new Response('', { status: 404 }) : new Response(new Uint8Array([9])))
    const { value } = await settle(createTrackerFiles())
    expect([...value.model]).toEqual([9])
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

    answer = () => new Response(new Uint8Array([3]))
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
    expect(sha(`public/tracker/${TRACKER_VERSION}/face_landmarker.task`))
      .toBe('64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff')
  })
})
