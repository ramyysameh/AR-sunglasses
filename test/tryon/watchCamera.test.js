import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchCamera } from '../../src/support/watchCamera.js'

function setup({ frames = true, canCountFrames = true } = {}) {
  const track = new EventTarget()
  let callback = null
  const video = { paused: false, play: vi.fn(async () => {}) }
  if (canCountFrames) video.requestVideoFrameCallback = (fn) => { callback = fn; return 1 }
  if (canCountFrames) video.cancelVideoFrameCallback = () => { callback = null }
  const state = { frames }
  const timer = setInterval(() => { if (state.frames) { const fn = callback; callback = null; fn?.() } }, 33)
  const onLost = vi.fn()
  const stop = watchCamera(video, { getVideoTracks: () => [track] }, onLost)
  return { track, video, state, onLost, stop, timer }
}
const see = (state) => { document.visibilityState = state; document.dispatchEvent(new Event('visibilitychange')) }

let drawing

beforeEach(() => {
  vi.useFakeTimers()
  drawing = true
  // As in a browser: a page that is not being drawn holds its callbacks back.
  const draw = (fn) => setTimeout(() => (drawing ? fn() : draw(fn)), 16)
  vi.stubGlobal('requestAnimationFrame', draw)
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('watchCamera', () => {
  it('leaves a camera that keeps sending pictures alone', () => {
    const { onLost } = setup()
    vi.advanceTimersByTime(60_000)
    expect(onLost).not.toHaveBeenCalled()
  })

  it('reports a camera that was switched off, once', async () => {
    const { track, onLost } = setup()
    track.dispatchEvent(new Event('ended'))
    track.dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(onLost).toHaveBeenCalledTimes(1)
  })

  it('reports a picture that has frozen', () => {
    const { state, onLost } = setup()
    vi.advanceTimersByTime(3000)
    state.frames = false
    vi.advanceTimersByTime(4000)
    expect(onLost).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5000)
    expect(onLost).toHaveBeenCalledTimes(1)
  })

  it('does not judge a page the shopper cannot see, and restarts the picture on return', () => {
    const { video, state, onLost } = setup()
    see('hidden')
    state.frames = false
    video.paused = true
    vi.advanceTimersByTime(60_000)
    expect(onLost).not.toHaveBeenCalled()
    see('visible')
    expect(video.play).toHaveBeenCalled()
    state.frames = true
    vi.advanceTimersByTime(20_000)
    expect(onLost).not.toHaveBeenCalled()
  })

  it('waits for the shopper to come back before reporting a camera taken away meanwhile', async () => {
    const { track, onLost } = setup()
    see('hidden')
    track.dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(onLost).not.toHaveBeenCalled()
    see('visible')
    await vi.advanceTimersByTimeAsync(100)
    expect(onLost).toHaveBeenCalledTimes(1)
  })

  it('leaves the camera alone while the try-on is closed', async () => {
    const { track, state, onLost } = setup()
    drawing = false
    state.frames = false
    track.dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onLost).not.toHaveBeenCalled()
  })

  it('does not call a browser that cannot count frames frozen', () => {
    const { onLost } = setup({ canCountFrames: false })
    vi.advanceTimersByTime(60_000)
    expect(onLost).not.toHaveBeenCalled()
  })

  it('says nothing after it is stopped', async () => {
    const { track, state, onLost, stop } = setup()
    stop()
    state.frames = false
    track.dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onLost).not.toHaveBeenCalled()
  })
})
