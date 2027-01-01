import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stubs = vi.hoisted(() => ({ tracker: null, loop: null, watch: null, stopWatch: null }))

vi.mock('../../src/support/whenShown.js', () => ({ whenShown: async () => {} }))
vi.mock('../../src/support/watchCamera.js', () => ({
  watchCamera: (video, stream, onLost) => { stubs.watch = onLost; return stubs.stopWatch },
}))
vi.mock('../../src/tracking/FaceTracker.js', () => ({
  FaceTracker: class {
    constructor(on) { this.on = on; this.dispose = vi.fn(); this.warmUp = vi.fn(); this.upgrade = vi.fn(); stubs.tracker = this }
    async init() { return this }
  },
}))
vi.mock('../../src/core/RenderLoop.js', () => ({
  RenderLoop: class {
    constructor(on) { this.on = on; this.start = vi.fn(); this.stop = vi.fn(); this.dispose = vi.fn(); stubs.loop = this }
    async init() { return this }
    warmUp() {}
    setModelConfig() {}
    setGlassesRoot() {}
    setFaceOccluder() {}
  },
}))
vi.mock('../../src/occlusion/FaceOccluder.js', () => ({ FaceOccluder: class { async init() { return this } } }))
vi.mock('../../src/models/GlassesModelLoader.js', () => ({ GlassesModelLoader: class { async init() { return this } async load() { return {} } } }))
vi.mock('../../src/models/modelDownload.js', () => ({ fetchModelBytes: async () => new ArrayBuffer(1) }))

const { MediaPipeThreeProvider } = await import('../../src/tryon/providers/MediaPipeThreeProvider.js')
const { CameraError } = await import('../../src/support/capabilities.js')

const stream = () => ({ getTracks: () => [{ stop: vi.fn() }], getVideoTracks: () => [] })
const settle = () => vi.advanceTimersByTimeAsync(0)
const element = () => ({ style: {}, addEventListener: vi.fn(), removeEventListener: vi.fn() })

async function started() {
  const provider = new MediaPipeThreeProvider()
  provider._startCamera = vi.fn(async () => { provider.stream = stream() })
  provider._initCamera = () => ({})
  const loadingEl = { style: {}, textContent: '' }
  const failed = vi.fn()
  const recovered = vi.fn()
  provider.on('failed', ({ error }) => failed(error))
  provider.on('recovered', ({ part }) => recovered(part))
  await provider.init({}, { video: element(), canvas: element(), loadingEl, defaultSkuKey: 'sunglasses' })
  await provider.start()
  provider._setLoading('')
  return { provider, loadingEl, failed, recovered }
}

beforeEach(() => {
  vi.useFakeTimers()
  stubs.stopWatch = vi.fn()
  vi.stubGlobal('window', { location: { search: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('MediaPipeThreeProvider when the camera stops', () => {
  it('starts it again by itself, telling the shopper to wait', async () => {
    const { provider, loadingEl, failed, recovered } = await started()
    stubs.watch()
    expect(loadingEl.textContent).toBe('One moment…')
    await settle()
    expect(provider._startCamera).toHaveBeenCalledTimes(2)
    expect(loadingEl.textContent).toBe('')
    expect(recovered).toHaveBeenCalledWith('camera')
    expect(failed).not.toHaveBeenCalled()
  })

  it('says why when it cannot, and can be resumed without loading anything again', async () => {
    const { provider, failed } = await started()
    const busy = new CameraError({ ok: false, reason: 'camera-busy', message: 'busy', recoverable: true }, null)
    provider._startCamera.mockRejectedValueOnce(busy)
    stubs.watch()
    await settle()
    expect(failed).toHaveBeenCalledWith(busy)
    expect(stubs.loop.stop).toHaveBeenCalled()
    expect(provider.canResume).toBe(true)
    await provider.resume()
    await provider.start()
    expect(stubs.loop.start).toHaveBeenCalledTimes(2)
  })

  it('takes the last drawn glasses off the screen behind the message, and puts them back on resuming', async () => {
    const { provider } = await started()
    provider._startCamera.mockRejectedValueOnce(new Error('busy'))
    stubs.watch()
    await settle()
    expect(provider.canvas.style.visibility).toBe('hidden')
    await provider.resume()
    await provider.start()
    expect(provider.canvas.style.visibility).toBe('')
  })

  it('does not restart a camera that keeps stopping, over and over', async () => {
    const { provider, failed } = await started()
    stubs.watch()
    await settle()
    vi.advanceTimersByTime(3000)
    stubs.watch()
    await settle()
    expect(provider._startCamera).toHaveBeenCalledTimes(2)
    expect(failed.mock.calls[0][0]).toMatchObject({ reason: 'camera-lost', recoverable: true })
  })

  it('switches off a camera that comes back after the try-on was closed', async () => {
    const { provider } = await started()
    const late = { stop: vi.fn() }
    provider._startCamera.mockImplementationOnce(async () => {
      await provider.destroy()
      provider.stream = { getTracks: () => [late], getVideoTracks: () => [] }
    })
    stubs.watch()
    await settle()
    expect(late.stop).toHaveBeenCalled()
  })
})

describe('MediaPipeThreeProvider when the tracker loses its graphics', () => {
  it('waits while the face tracker is replaced', async () => {
    const { loadingEl, recovered } = await started()
    stubs.tracker.on.onInterrupted()
    expect(loadingEl.textContent).toBe('One moment…')
    stubs.tracker.on.onRecovered()
    expect(loadingEl.textContent).toBe('')
    expect(recovered).toHaveBeenCalledWith('tracker')
  })

  it('keeps the message up until everything that broke is back', async () => {
    const { loadingEl } = await started()
    stubs.tracker.on.onInterrupted()
    stubs.watch()
    await settle()
    expect(loadingEl.textContent).toBe('One moment…')
    stubs.tracker.on.onRecovered()
    expect(loadingEl.textContent).toBe('')
  })

  it('ends the session when the tracker cannot be replaced', async () => {
    const { provider, failed } = await started()
    const error = new Error('gone')
    stubs.tracker.on.onInterrupted()
    stubs.tracker.on.onFailed(error)
    expect(failed).toHaveBeenCalledWith(error)
    expect(provider.canResume).toBe(false)
    expect(provider.stream).toBeNull()
  })

  it('reports only the first of several failures', async () => {
    const { failed } = await started()
    stubs.tracker.on.onFailed(new Error('a'))
    stubs.tracker.on.onFailed(new Error('b'))
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('does not start on a tracker that died while the try-on was still closed', async () => {
    const provider = new MediaPipeThreeProvider()
    provider._startCamera = vi.fn(async () => {})
    provider._initCamera = () => ({})
    await provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    const error = new Error('gone')
    stubs.tracker.on.onFailed(error)
    await expect(provider.start()).rejects.toBe(error)
    expect(provider.canResume).toBe(false)
  })
})

describe('MediaPipeThreeProvider camera start', () => {
  it('gives up on a camera that never sends a picture', async () => {
    const provider = new MediaPipeThreeProvider()
    provider.video = element()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream() } })
    const outcome = provider._startCamera().catch((error) => error)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(await outcome).toMatchObject({ reason: 'camera-silent', recoverable: true })
  })

  it('explains a picture the browser refuses to play', async () => {
    const provider = new MediaPipeThreeProvider()
    provider.video = { ...element(), readyState: 1, videoWidth: 4, videoHeight: 4, play: async () => { throw new DOMException('x', 'NotSupportedError') } }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream() } })
    await expect(provider._startCamera()).rejects.toMatchObject({ reason: 'camera-error', recoverable: true })
  })
})
