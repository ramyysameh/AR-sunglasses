import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// On some phones the GPU tracker starts without an error but never sees the
// camera picture. It then reports "no face" forever (or landmarks far outside
// the picture), and the shopper gets a camera with no glasses and no message.
const mp = vi.hoisted(() => ({ created: [], hold: null }))

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: vi.fn(async () => ({})) },
  FaceLandmarker: {
    createFromOptions: vi.fn(async (fileset, options) => {
      const landmarker = { delegate: options.baseOptions.delegate, close: vi.fn(), detectForVideo: vi.fn(() => mp[landmarker.delegate]()) }
      mp.created.push(landmarker)
      if (landmarker.delegate === 'CPU') await mp.hold
      return landmarker
    }),
  },
}))

const { FaceTracker } = await import('../../src/tracking/FaceTracker.js')

const face = (x = 0.5) => ({
  faceLandmarks: [Array.from({ length: 478 }, (_, i) => ({ x: x + (i % 20) * 0.01, y: 0.4 + (i % 24) * 0.01, z: 0 }))],
  facialTransformationMatrixes: [{ data: new Array(16).fill(0) }],
})
const nothing = () => ({ faceLandmarks: [], facialTransformationMatrixes: [] })

const pixels = { data: new Uint8ClampedArray(4), width: 1, height: 1 }
const flush = () => new Promise((resolve) => setImmediate(resolve))

async function startTracker() {
  const tracker = await new FaceTracker({ copyFrame: () => pixels }).init()
  const video = { readyState: 2, currentTime: 0, videoWidth: 480, videoHeight: 640 }
  let time = 0
  /** Plays `ms` of 30 fps video and returns the last result. */
  const play = async (ms) => {
    let result = null
    for (const end = time + ms; time < end;) {
      time += 33
      video.currentTime = time / 1000
      result = tracker.detect(video, time)
      await flush()
    }
    return result
  }
  return { tracker, play }
}

const cpu = () => mp.created.find((l) => l.delegate === 'CPU')
const gpu = () => mp.created.find((l) => l.delegate === 'GPU')

beforeEach(() => {
  mp.created.length = 0
  mp.hold = null
  mp.GPU = nothing
  mp.CPU = () => face()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1]))))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('FaceTracker when the GPU tracker cannot see the camera', () => {
  it('takes over with a CPU tracker fed plain pixels', async () => {
    const { play } = await startTracker()
    expect((await play(1000)).faceLandmarks).toHaveLength(0)
    expect(cpu()).toBeUndefined()

    expect((await play(5000)).faceLandmarks).toHaveLength(1)
    expect(cpu().detectForVideo.mock.calls[0][0]).toBe(pixels)
    expect(gpu().close).toHaveBeenCalled()
  })

  it('treats landmarks far outside the picture as no face', async () => {
    mp.GPU = () => face(300)
    const { play } = await startTracker()
    expect((await play(500)).faceLandmarks).toHaveLength(0)
    const result = await play(5000)
    expect(result.faceLandmarks[0][0].x).toBeCloseTo(0.5)
  })

  it('takes over when the GPU tracker throws on every frame', async () => {
    mp.GPU = () => { throw new Error('context lost') }
    const { play } = await startTracker()
    expect((await play(6000)).faceLandmarks).toHaveLength(1)
  })

  it('takes over when the GPU tracker breaks after working, even with a backup dropped earlier', async () => {
    const { play } = await startTracker()
    mp.CPU = nothing
    await play(4000)
    mp.GPU = () => face()
    await play(500)
    expect(cpu().close).toHaveBeenCalled()

    mp.CPU = () => face()
    mp.GPU = () => { throw new Error('context lost') }
    expect((await play(6000)).faceLandmarks).toHaveLength(1)
  })

  it('leaves a working phone alone, even if the face goes away later', async () => {
    mp.GPU = () => face()
    const { play } = await startTracker()
    await play(1000)
    mp.GPU = nothing
    await play(10000)
    expect(cpu()).toBeUndefined()
  })

  it('keeps the GPU tracker when the camera simply had nobody in it', async () => {
    mp.CPU = nothing
    const { play } = await startTracker()
    await play(5000)
    expect(cpu()).toBeDefined()
    expect(gpu().close).not.toHaveBeenCalled()

    mp.GPU = () => face(0.3)
    mp.CPU = () => face(0.6)
    const result = await play(1000)
    expect(result.faceLandmarks[0][0].x).toBeCloseTo(0.3)
    expect(cpu().close).toHaveBeenCalled()
    expect(gpu().close).not.toHaveBeenCalled()
  })

  it('releases a CPU tracker that finishes loading after the try-on was closed', async () => {
    let release
    mp.hold = new Promise((resolve) => { release = resolve })
    const { tracker, play } = await startTracker()
    await play(5000)
    tracker.dispose()
    release()
    await flush()
    expect(cpu().close).toHaveBeenCalled()
  })

  it('carries on without the CPU tracker if it cannot be loaded', async () => {
    const { play } = await startTracker()
    mp.hold = Promise.reject(new Error('offline'))
    mp.hold.catch(() => {})
    expect((await play(6000)).faceLandmarks).toHaveLength(0)
    mp.GPU = () => face()
    expect((await play(100)).faceLandmarks).toHaveLength(1)
  })
})
