import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { LocalFaceScanner } from '../../src/fit/LocalFaceScanner.js'

function frontPose(yawDeg = 0) {
  const anchor = { x: 0, y: 0, z: 0 }
  return {
    poseQuality: 1,
    anchorPoints: { bridgeCenter: anchor, irisCenter: anchor },
    rawMatrix: new THREE.Matrix4().makeTranslation(0, 0, -0.5),
    rawPose: { euler: { y: THREE.MathUtils.degToRad(yawDeg) } },
    faceMetrics: { weightedFaceSpan: 0.14 },
  }
}

describe('LocalFaceScanner', () => {
  it('locks on from the front view alone -- no head-turn stages', () => {
    const scanner = new LocalFaceScanner()
    const stages = new Set()
    let state = scanner.getState()
    for (let i = 0; i < 40 && !state.isReady; i++) {
      stages.add(state.activeStage)
      state = scanner.update(frontPose())
    }

    expect(state.isReady).toBe(true)
    expect([...stages]).toEqual(['front'])
    expect(state.profile.faceWidth).toBeCloseTo(0.14)
  })

  it('reports finite progress that climbs toward 1 while scanning', () => {
    const scanner = new LocalFaceScanner()
    const first = scanner.update(frontPose())
    const second = scanner.update(frontPose())

    expect(Number.isFinite(first.quality)).toBe(true)
    expect(second.quality).toBeGreaterThan(first.quality)
    expect(second.quality).toBeLessThan(1)
  })

  describe('on a face that is never straight-on', () => {
    // 30 fps of the same held pose, until ready or `ms` have passed.
    function hold(yawDeg, ms) {
      let time = 0
      const scanner = new LocalFaceScanner({ now: () => time })
      let state = scanner.getState()
      for (; time <= ms && !state.isReady; time += 33) state = scanner.update(frontPose(yawDeg))
      return { state, time }
    }

    it.each([12, -21, 30])('still shows the glasses at %i degrees, after waiting for a front view', (yaw) => {
      const { state, time } = hold(yaw, 5000)
      expect(state.isReady).toBe(true)
      expect(time).toBeGreaterThan(1000)
      expect(time).toBeLessThan(2000)
    })

    it('does not keep a turned face\'s width, which reads too narrow', () => {
      expect(hold(20, 5000).state.profile.faceWidth).toBeNull()
    })

    it('does not start on a face close to profile', () => {
      expect(hold(45, 5000).state.isReady).toBe(false)
    })

    it('restarts the wait when the face was lost', () => {
      let time = 0
      const scanner = new LocalFaceScanner({ now: () => time })
      for (; time < 1000; time += 33) scanner.update(frontPose(15))
      scanner.reset()
      time += 5000
      expect(scanner.update(frontPose(15)).isReady).toBe(false)
    })
  })
})

it('resumes from reliable turns without carrying over the old width', () => {
  const scanner = new LocalFaceScanner()
  expect(scanner.update(frontPose(50), true).isReady).toBe(false)
  expect(scanner.update(frontPose(25)).isReady).toBe(false)
  expect(scanner.update(frontPose(25), true).profile.faceWidth).toBeNull()
  for (let i = 0; i < 12; i++) scanner.update(frontPose())
  expect(scanner.getState().profile.faceWidth).toBeCloseTo(0.14)
})
