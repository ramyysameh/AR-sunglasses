import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FaceTracker } from '../../src/tracking/FaceTracker.js'

const context = { fillRect: vi.fn() }
const canvas = { width: 0, height: 0, getContext: () => context }

function trackerWith(detectForVideo) {
  const tracker = new FaceTracker()
  tracker.faceLandmarker = { detectForVideo, close: vi.fn() }
  return tracker
}

beforeEach(() => { vi.stubGlobal('document', { createElement: () => canvas }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('FaceTracker.warmUp', () => {
  it('runs one detection on a blank picture and leaves no trace of it', () => {
    const detect = vi.fn(() => ({ faceLandmarks: [] }))
    const tracker = trackerWith(detect)
    tracker.warmUp()

    expect(detect).toHaveBeenCalledTimes(1)
    expect(detect.mock.calls[0][0]).toBe(canvas)
    expect(canvas.width).toBeGreaterThan(0)
    // The first camera frame must count as the first, or its timing is wrong.
    expect(tracker.lastResult).toBeNull()
    expect(tracker.lastVideoTime).toBeNull()
    expect(tracker.lastDetectionTimestamp).toBeNull()
  })

  it('never uses a later timestamp than the camera frames that follow', () => {
    const times = []
    const tracker = trackerWith((_, t) => { times.push(t); return { faceLandmarks: [] } })
    tracker.warmUp()
    tracker.detect({ readyState: 4, currentTime: 0.1 }, performance.now())
    // MediaPipe throws when timestamps do not increase.
    expect(times[1]).toBeGreaterThan(times[0])
  })

  it('is only a head start: a failure is not reported', () => {
    const tracker = trackerWith(() => { throw new Error('GPU busy') })
    expect(() => tracker.warmUp()).not.toThrow()
  })
})
