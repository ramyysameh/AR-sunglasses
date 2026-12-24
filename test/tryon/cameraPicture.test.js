import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/tracking/FaceTracker.js', () => ({ FaceTracker: class {} }))

import { MediaPipeThreeProvider } from '../../src/tryon/providers/MediaPipeThreeProvider.js'

afterEach(() => { vi.unstubAllGlobals() })

describe('camera picture', () => {
  // In Low Power Mode, Safari on iPhone puts its own play/pause button over any
  // video with the autoplay attribute, whether or not it has controls.
  it('is not marked autoplay', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
    const tag = html.match(/<video id="camera-feed"[^>]*>/)[0]
    expect(tag).not.toMatch(/autoplay/i)
    expect(tag).toMatch(/playsinline/)
    expect(tag).toMatch(/muted/)
  })

  it('is started by the provider instead', async () => {
    const stream = { getTracks: () => [] }
    vi.stubGlobal('window', { location: { search: '' } })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } })
    const provider = new MediaPipeThreeProvider()
    provider.video = { readyState: 1, videoWidth: 640, videoHeight: 480, play: vi.fn(async () => {}) }
    await provider._startCamera()
    expect(provider.video.srcObject).toBe(stream)
    expect(provider.video.play).toHaveBeenCalledOnce()
  })
})
