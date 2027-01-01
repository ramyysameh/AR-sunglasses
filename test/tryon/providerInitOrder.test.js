import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Everything network- or GPU-bound is stubbed; what is under test is only the
// ORDER in which MediaPipeThreeProvider.init starts things.
const stubs = vi.hoisted(() => ({ loops: [], trackers: [], fetchModelBytes: null, loads: [], shown: Promise.resolve() }))

vi.mock('../../src/support/whenShown.js', () => ({ whenShown: () => stubs.shown }))

vi.mock('../../src/tracking/FaceTracker.js', () => ({
  FaceTracker: class {
    constructor() {
      this.dispose = vi.fn()
      this.warmUp = vi.fn()
      this.upgrade = vi.fn()
      this.init = vi.fn(() => new Promise((resolve, reject) => { this.release = () => resolve(this); this.fail = reject }))
      stubs.trackers.push(this)
    }
  },
}))

vi.mock('../../src/core/RenderLoop.js', () => ({
  RenderLoop: class {
    constructor() {
      this.warmUp = vi.fn()
      this.dispose = vi.fn()
      stubs.loops.push(this)
    }
    async init() {
      stubs.onLoopInit?.()
      return this
    }
    stop() {}
    setModelConfig() {}
    setGlassesRoot() {}
    setFaceOccluder() {}
  },
}))

vi.mock('../../src/occlusion/FaceOccluder.js', () => ({
  FaceOccluder: class { async init() { return this } },
}))

vi.mock('../../src/models/GlassesModelLoader.js', () => {
  return {
    GlassesModelLoader: class {
      async init() { return this }
      async load(url, key, options) {
        stubs.loads.push({ url, key, bytes: await options?.bytes })
        return {}
      }
    },
  }
})

vi.mock('../../src/models/modelDownload.js', () => {
  stubs.fetchModelBytes = vi.fn(async (url) => ({ bytesFor: url }))
  return { fetchModelBytes: stubs.fetchModelBytes }
})

const { MediaPipeThreeProvider } = await import('../../src/tryon/providers/MediaPipeThreeProvider.js')
const { getGlassesModelUrl, registerRuntimeGlassesConfig } = await import('../../src/config/arConfig.js')

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function providerWithCamera(camera) {
  const provider = new MediaPipeThreeProvider()
  provider._startCamera = vi.fn(() => camera.promise)
  provider._initCamera = vi.fn(() => ({}))
  return provider
}

const element = () => ({ style: {}, addEventListener: vi.fn() })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.useRealTimers()
  stubs.trackers.length = 0
  stubs.loops.length = 0
  stubs.onLoopInit = null
  stubs.loads.length = 0
  stubs.shown = Promise.resolve()
  stubs.fetchModelBytes.mockClear()
  vi.stubGlobal('window', { location: { search: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MediaPipeThreeProvider.init ordering', () => {
  it('downloads the face tracker and the glasses while the camera prompt is still open', async () => {
    const camera = deferred()
    const skuKey = deferred()
    const provider = providerWithCamera(camera)
    const url = getGlassesModelUrl(registerRuntimeGlassesConfig('__order_test__', { modelUrl: '/models/remote.glb' }))

    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: skuKey.promise })
    await flush()

    // Camera prompt is open and the shop's config has not answered yet --
    // the tracker must already be loading.
    expect(provider._startCamera).toHaveBeenCalled()
    expect(stubs.trackers).toHaveLength(1)
    expect(stubs.trackers[0].init).toHaveBeenCalled()

    // As soon as the config names a model, its download starts -- still
    // without waiting for the camera.
    skuKey.resolve('__order_test__')
    await flush()
    expect(stubs.fetchModelBytes).toHaveBeenCalledWith(url)

    camera.resolve()
    stubs.trackers[0].release()
    await ready

    expect(stubs.loads).toEqual([{ url, key: '__order_test__', bytes: { bytesFor: url } }])
    expect(provider.currentSkuKey).toBe('__order_test__')
  })

  it('downloads everything but leaves the camera alone until the shopper opens the try-on', async () => {
    const camera = deferred()
    const opened = deferred()
    stubs.shown = opened.promise
    const provider = providerWithCamera(camera)

    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    await flush()
    expect(stubs.trackers[0].init).toHaveBeenCalled()
    expect(stubs.fetchModelBytes).toHaveBeenCalled()
    stubs.trackers[0].release()
    await flush()
    // Its slow first run is out of the way before the tap, too.
    expect(stubs.trackers[0].warmUp).toHaveBeenCalledTimes(1)
    // So are the glasses: loaded and drawn once, ready for the first face.
    expect(stubs.loads).toHaveLength(1)
    expect(stubs.loops[0].warmUp).toHaveBeenCalledTimes(1)
    expect(provider._startCamera).not.toHaveBeenCalled()

    opened.resolve()
    await flush()
    expect(provider._startCamera).toHaveBeenCalledTimes(1)
    camera.resolve()
    await ready
  })

  it('gets the glasses ready while the face tracker is still downloading', async () => {
    const ready = providerWithCamera(deferred())
    ready.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' }).catch(() => {})
    await flush()
    expect(stubs.loads).toHaveLength(1)
    expect(stubs.loops[0].warmUp).toHaveBeenCalledTimes(1)
  })

  it('reports a tracker that cannot be had at once, without waiting for the glasses', async () => {
    const provider = providerWithCamera({ promise: Promise.resolve() })
    stubs.fetchModelBytes.mockReturnValueOnce(new Promise(() => {}))
    const outcome = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
      .then(() => 'started', (error) => error.message)
    await flush()
    stubs.trackers[0].fail(new Error('no tracker'))
    expect(await Promise.race([outcome, flush().then(() => 'still waiting')])).toBe('no tracker')
  })

  it('upgrades the tracker only after a long browse, and only while the try-on is still closed', async () => {
    const opened = deferred()
    stubs.shown = opened.promise
    const provider = providerWithCamera({ promise: Promise.resolve() })
    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    await flush()
    expect(stubs.trackers[0].upgrade).not.toHaveBeenCalled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    stubs.trackers[0].release()
    await provider._prepared
    vi.advanceTimersByTime(19_000)
    expect(stubs.trackers[0].upgrade).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(stubs.trackers[0].upgrade).toHaveBeenCalledTimes(1)
    const [stillClosed] = stubs.trackers[0].upgrade.mock.calls[0]
    expect(stillClosed()).toBe(true)
    opened.resolve()
    await ready
    expect(stillClosed()).toBe(false)
  })

  it('tells the shopper in plain words when the 3D graphics cannot start', async () => {
    const raw = new Error('Error creating WebGL context.')
    stubs.onLoopInit = () => { throw raw }
    const camera = deferred()
    camera.resolve()
    const ready = providerWithCamera(camera).init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    stubs.trackers[0].release()
    await expect(ready).rejects.toMatchObject({
      name: 'TryOnError',
      message: expect.stringContaining('Close other tabs and apps'),
      recoverable: true,
      cause: raw,
    })
  })

  it('lets go of everything it prepared when the camera is refused after opening', async () => {
    const camera = deferred()
    const provider = providerWithCamera(camera)
    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    stubs.trackers[0].release()
    await flush()
    camera.reject(new Error('blocked'))
    await expect(ready).rejects.toThrow('blocked')

    await provider.destroy()
    expect(stubs.trackers[0].dispose).toHaveBeenCalled()
    expect(stubs.loops[0].dispose).toHaveBeenCalled()
  })

  it('keeps what it prepared when the camera is refused, and only asks for the camera again', async () => {
    const provider = providerWithCamera(deferred())
    provider._startCamera.mockRejectedValueOnce(new Error('blocked')).mockResolvedValueOnce()
    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    await expect(ready).rejects.toThrow('blocked')
    expect(provider.canResume).toBe(true)

    // Still loading when the camera was refused: it carries on meanwhile.
    stubs.trackers[0].release()
    await provider.resume()
    expect(provider._startCamera).toHaveBeenCalledTimes(2)
    expect(stubs.trackers).toHaveLength(1)
    expect(stubs.trackers[0].dispose).not.toHaveBeenCalled()
    expect(stubs.loops).toHaveLength(1)
    expect(stubs.loads).toHaveLength(1)
  })

  it('has nothing to resume when the glasses are what failed, or after destroy', async () => {
    const failed = providerWithCamera({ promise: Promise.resolve() })
    stubs.fetchModelBytes.mockRejectedValueOnce(new Error('no glasses'))
    await expect(failed.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' }))
      .rejects.toThrow('no glasses')
    expect(failed.canResume).toBe(false)

    const camera = deferred()
    const closed = providerWithCamera(camera)
    const ready = closed.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    camera.reject(new Error('blocked'))
    await expect(ready).rejects.toThrow('blocked')
    await closed.destroy()
    expect(closed.canResume).toBe(false)
  })

  it('stops preparing once destroyed, so a new start has the canvas to itself', async () => {
    const camera = deferred()
    const provider = providerWithCamera(camera)
    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    await flush()
    camera.reject(new Error('blocked'))
    await expect(ready).rejects.toThrow('blocked')
    await provider.destroy()

    stubs.trackers[0].release()
    await flush()
    expect(stubs.trackers[0].dispose).toHaveBeenCalled()
    expect(stubs.loops).toHaveLength(1)
    expect(stubs.loops[0].dispose).toHaveBeenCalled()
  })

  it('lets go of a renderer that was still starting when the try-on was closed', async () => {
    const provider = providerWithCamera(deferred())
    let closed
    stubs.onLoopInit = () => { closed = provider.destroy() }
    provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' }).catch(() => {})
    stubs.trackers[0].release()
    await flush()
    await closed
    expect(stubs.loops[0].dispose).toHaveBeenCalled()
    expect(stubs.loads).toHaveLength(0)
    expect(window.addEventListener).not.toHaveBeenCalled()
  })

  it('never asks for the camera when the glasses already failed to load', async () => {
    const opened = deferred()
    stubs.shown = opened.promise
    const provider = providerWithCamera(deferred())
    stubs.fetchModelBytes.mockRejectedValueOnce(new Error('no glasses'))

    await expect(provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' }))
      .rejects.toThrow('no glasses')
    opened.resolve()
    await flush()
    expect(provider._startCamera).not.toHaveBeenCalled()
  })

  it('still accepts a plain SKU key', async () => {
    const camera = deferred()
    const provider = providerWithCamera(camera)

    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    camera.resolve()
    await flush()
    stubs.trackers[0].release()
    await ready

    expect(provider.currentSkuKey).toBe('sunglasses')
    expect(stubs.loads[0].url).toBe(getGlassesModelUrl('sunglasses'))
  })

  it('releases a tracker that was still loading when it was destroyed', async () => {
    const camera = deferred()
    const provider = providerWithCamera(camera)

    const ready = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
    const refused = new Error('Camera access was blocked')
    camera.reject(refused)
    await expect(ready).rejects.toBe(refused)
    await provider.destroy()

    // The tracker was mid-load when the camera failed; once it finishes it
    // must not be left holding a WebGL context nobody will ever close.
    stubs.trackers[0].release()
    await flush()
    expect(stubs.trackers[0].dispose).toHaveBeenCalled()
  })

  it('reports a refused config at once, without waiting for the face tracker', async () => {
    const camera = deferred()
    const skuKey = deferred()
    const provider = providerWithCamera(camera)
    const outcome = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: skuKey.promise })
      .then(() => 'started', (error) => error.message)
    camera.resolve()
    await flush()
    skuKey.reject(new Error('no try-on here'))

    // The tracker (~7 MB) has still not arrived.
    expect(await Promise.race([outcome, flush().then(() => 'still waiting')])).toBe('no try-on here')

    // main.js destroys it then; the tracker must still be released once it lands.
    expect(provider.canResume).toBe(false)
    await provider.destroy()
    stubs.trackers[0].release()
    await flush()
    expect(stubs.trackers[0].dispose).toHaveBeenCalledTimes(1)
  })

  it('reports a failed model download at once, without waiting for the face tracker', async () => {
    const camera = deferred()
    const provider = providerWithCamera(camera)
    stubs.fetchModelBytes.mockRejectedValueOnce(new Error('no glasses'))
    const outcome = provider.init({}, { video: element(), canvas: element(), defaultSkuKey: 'sunglasses' })
      .then(() => 'started', (error) => error.message)
    camera.resolve()

    expect(await Promise.race([outcome, flush().then(() => 'still waiting')])).toBe('no glasses')
  })
})
