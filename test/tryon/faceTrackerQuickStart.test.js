import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// On Windows the GPU tracker's first run compiles for 6-9 s with the page
// frozen; the CPU one answers in 0.2 s. So Windows starts on the CPU, and moves
// to the smoother GPU tracker only while nobody is looking.
const mp = vi.hoisted(() => ({ created: [], failGpu: false }))

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { isSimdSupported: async () => true },
  FaceLandmarker: {
    createFromOptions: vi.fn(async (fileset, { baseOptions: { delegate } }) => {
      if (delegate === 'GPU' && mp.failGpu) throw new Error('no WebGL')
      const landmarker = { delegate, close: vi.fn(), detectForVideo: vi.fn(() => ({ faceLandmarks: [] })) }
      mp.created.push(landmarker)
      return landmarker
    }),
  },
}))

const { FaceTracker } = await import('../../src/tracking/FaceTracker.js')

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/159.0 Safari/537.36'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/159.0 Mobile Safari/537.36'
const start = (userAgent) => {
  vi.stubGlobal('navigator', { userAgent })
  return new FaceTracker({ files: { load: async () => ({ fileset: {}, model: new Uint8Array([1]) }) }, copyFrame: () => 'pixels' }).init()
}
const made = (delegate) => mp.created.filter((l) => l.delegate === delegate)

beforeEach(() => {
  mp.created.length = 0
  mp.failGpu = false
  const canvas = { getContext: () => ({ fillRect() {} }), addEventListener() {} }
  vi.stubGlobal('document', { createElement: () => canvas })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('starting the face tracker', () => {
  it('uses the GPU at once everywhere but on Windows, with nothing to upgrade', async () => {
    const tracker = await start(ANDROID)
    await tracker.upgrade(() => true)
    expect(mp.created.map((l) => l.delegate)).toEqual(['GPU'])
  })

  it('uses the CPU first on Windows, fed with copied pixels', async () => {
    const tracker = await start(WINDOWS)
    expect(mp.created.map((l) => l.delegate)).toEqual(['CPU'])
    tracker.detect({ readyState: 4, currentTime: 0.1 }, 10)
    expect(made('CPU')[0].detectForVideo).toHaveBeenCalledWith('pixels', 10)
  })

  it('moves to a GPU tracker that has already had its slow first run', async () => {
    const tracker = await start(WINDOWS)
    await tracker.upgrade(() => true)
    const [gpu] = made('GPU')
    expect(gpu.detectForVideo).toHaveBeenCalledTimes(1)
    expect(tracker.faceLandmarker).toBe(gpu)
    expect(tracker.delegate).toBe('GPU')
    expect(made('CPU')[0].close).toHaveBeenCalledTimes(1)
  })

  it('stays on the CPU when the try-on was opened meanwhile, without the slow run', async () => {
    const tracker = await start(WINDOWS)
    await tracker.upgrade(() => false)
    expect(made('GPU').every((l) => l.close.mock.calls.length === 1 && !l.detectForVideo.mock.calls.length)).toBe(true)
    expect(tracker.faceLandmarker).toBe(made('CPU')[0])
    expect(made('CPU')[0].close).not.toHaveBeenCalled()
  })

  it('stays on the CPU when the GPU tracker cannot start', async () => {
    mp.failGpu = true
    const tracker = await start(WINDOWS)
    await tracker.upgrade(() => true)
    expect(tracker.faceLandmarker).toBe(made('CPU')[0])
    expect(tracker.delegate).toBe('CPU')
  })

  it('lets go of a GPU tracker that arrives after the try-on was closed for good', async () => {
    const tracker = await start(WINDOWS)
    const upgrading = tracker.upgrade(() => true)
    tracker.dispose()
    await upgrading
    expect(made('GPU')[0].close).toHaveBeenCalled()
    expect(tracker.faceLandmarker).toBeNull()
  })
})
