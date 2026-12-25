import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mp = vi.hoisted(() => ({ created: [], fail: () => null }))

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { isSimdSupported: async () => true },
  FaceLandmarker: {
    createFromOptions: vi.fn(async (fileset, options) => {
      const error = mp.fail(options.baseOptions.delegate)
      if (error) throw error
      const landmarker = { delegate: options.baseOptions.delegate, canvas: options.canvas, close: vi.fn(), detectForVideo: vi.fn(() => face()) }
      mp.created.push(landmarker)
      return landmarker
    }),
  },
}))

const { FaceTracker } = await import('../../src/tracking/FaceTracker.js')
const { TryOnError } = await import('../../src/support/tryOnError.js')

function face() {
  return {
    faceLandmarks: [Array.from({ length: 478 }, (_, i) => ({ x: 0.5 + (i % 20) * 0.01, y: 0.5, z: 0 }))],
    facialTransformationMatrixes: [{ data: new Array(16).fill(0) }],
  }
}
const files = { load: vi.fn(async () => ({ fileset: {}, model: new Uint8Array([1]) })) }
const video = (t) => ({ readyState: 2, currentTime: t, videoWidth: 4, videoHeight: 4 })
const on = () => ({ onInterrupted: vi.fn(), onRecovered: vi.fn(), onFailed: vi.fn() })
const lose = (landmarker) => landmarker.canvas.dispatchEvent(new Event('webglcontextlost'))
const start = (handlers = on()) => new FaceTracker({ files, copyFrame: () => ({}), ...handlers }).init()
const settle = () => vi.runAllTimersAsync()

beforeEach(() => {
  vi.useFakeTimers()
  mp.created.length = 0
  mp.fail = () => null
  vi.stubGlobal('OffscreenCanvas', class extends EventTarget {})
  vi.stubGlobal('navigator', { userAgent: 'Chrome' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('FaceTracker when it cannot start', () => {
  it('says so in words for a shopper, and lets them try again', async () => {
    const raw = new Error('INTERNAL: Service "kGpuService" was not provided')
    mp.fail = () => raw
    await expect(start()).rejects.toMatchObject({
      name: 'TryOnError',
      message: expect.stringContaining('Close other tabs and apps'),
      recoverable: true,
      cause: raw,
    })
  })

  it('still names the connection when its files did not arrive', async () => {
    const offline = new TryOnError('tracker-download', 'Check your internet connection.')
    const tracker = new FaceTracker({ files: { load: async () => { throw offline } } })
    await expect(tracker.init()).rejects.toBe(offline)
  })
})

describe('FaceTracker when the browser takes its graphics away', () => {
  it('starts a new tracker and finds the face again', async () => {
    const handlers = on()
    const tracker = await start(handlers)
    tracker.detect(video(1), 1000)
    lose(mp.created[0])
    expect(handlers.onInterrupted).toHaveBeenCalledTimes(1)
    expect(tracker.detect(video(2), 1033)).toBeNull()

    await settle()
    expect(mp.created).toHaveLength(2)
    expect(mp.created[0].close).toHaveBeenCalled()
    expect(handlers.onRecovered).toHaveBeenCalledTimes(1)
    expect(tracker.detect(video(3), 1066).faceLandmarks).toHaveLength(1)
  })

  it('tries again when the graphics are not back yet', async () => {
    const handlers = on()
    await start(handlers)
    let failures = 2
    mp.fail = () => (failures-- > 0 ? new Error('no context') : null)
    lose(mp.created[0])
    await settle()
    expect(handlers.onRecovered).toHaveBeenCalledTimes(1)
    expect(handlers.onFailed).not.toHaveBeenCalled()
  })

  it('says so when it cannot be brought back', async () => {
    const handlers = on()
    await start(handlers)
    mp.fail = () => new Error('no context')
    lose(mp.created[0])
    await settle()
    expect(handlers.onRecovered).not.toHaveBeenCalled()
    expect(handlers.onFailed).toHaveBeenCalledTimes(1)
    expect(handlers.onFailed.mock.calls[0][0]).toMatchObject({ reason: 'tracker-lost', recoverable: true })
  })

  it('gives up on a tracker that keeps losing its graphics', async () => {
    const handlers = on()
    await start(handlers)
    for (let i = 0; i < 10 && !handlers.onFailed.mock.calls.length; i += 1) {
      lose(mp.created.at(-1))
      await settle()
    }
    expect(handlers.onFailed).toHaveBeenCalledTimes(1)
    expect(mp.created.length).toBeLessThan(8)
  })

  it('does nothing for a tracker that was already closed', async () => {
    const handlers = on()
    const tracker = await start(handlers)
    tracker.dispose()
    lose(mp.created[0])
    await settle()
    expect(handlers.onInterrupted).not.toHaveBeenCalled()
    expect(mp.created).toHaveLength(1)
  })

  it('closes a replacement that arrives after the try-on was closed', async () => {
    const tracker = await start()
    lose(mp.created[0])
    tracker.dispose()
    await settle()
    expect(mp.created.slice(1).every((l) => l.close.mock.calls.length === 1)).toBe(true)
  })
})

describe('FaceTracker start', () => {
  it('hands MediaPipe the files already downloaded, with nothing left to fetch', async () => {
    const { FaceLandmarker } = await import('@mediapipe/tasks-vision')
    FaceLandmarker.createFromOptions.mockClear()
    const fileset = { wasmLoaderPath: 'blob:1', wasmBinaryPath: 'blob:2' }
    const model = new Uint8Array([7])
    await new FaceTracker({ files: { load: async () => ({ fileset, model }) } }).init()
    const [given, options] = FaceLandmarker.createFromOptions.mock.calls[0]
    expect(given).toBe(fileset)
    expect(options.baseOptions).toEqual({ modelAssetBuffer: model, delegate: 'GPU' })
  })
})
