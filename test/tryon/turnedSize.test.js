import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { FaceFitSolver } from '../../src/fit/FaceFitSolver.js'

// A head 145 mm wide at the temples, half a metre from a phone camera, turned by
// `yawDeg` and projected through the same lens the solver assumes.
function scaleAt(yawDeg, metadata = {}) {
  const camera = new THREE.PerspectiveCamera(45.24, 720 / 1280, 0.001, 1000)
  camera._videoW = 720
  camera._videoH = 1280
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(yawDeg), 0, 'YXZ'))
  const head = new THREE.Vector3(0, 0, -0.5)
  const see = (x, y, z) => {
    const p = new THREE.Vector3(x, y, z).applyQuaternion(quaternion).add(head).project(camera)
    return { x: (1 - p.x) / 2, y: (1 - p.y) / 2, z: 0 }
  }
  const anchorPoints = {
    leftTemple: see(-0.0725, 0, -0.03), rightTemple: see(0.0725, 0, -0.03),
    leftCheek: see(-0.06, -0.04, 0), rightCheek: see(0.06, -0.04, 0),
    leftIris: see(-0.0315, 0, 0.03), rightIris: see(0.0315, 0, 0.03), irisCenter: see(0, 0, 0.03),
    bridgeCenter: see(0, 0, 0.05), bridgeTop: see(0, 0.01, 0.045), browCenter: see(0, 0.03, 0.045), noseTip: see(0, -0.03, 0.07),
  }
  const solution = new FaceFitSolver().solve({
    pose: { anchorPoints, faceMetrics: { weightedFaceSpan: 0.2 } },
    faceMatrix: new THREE.Matrix4().compose(head, quaternion, new THREE.Vector3(1, 1, 1)),
    scanProfile: { isReady: true, profile: null },
    skuFitMetadata: { frameWidthMeters: 0.145, scaleLimits: { min: 0.1, max: 10 }, ...metadata },
    camera,
  })
  return solution.glassesTransform.scale
}

// The first size drawn is held until the shopper faces the camera, so a head
// that starts turned must already give (close to) its straight-on size.
describe('glasses size on a turned head', () => {
  it.each([18, -20])('matches the straight-on size at %i degrees', (yaw) => {
    expect(Math.abs(scaleAt(yaw) / scaleAt(0) - 1)).toBeLessThan(0.025)
  })

  it.each([28, -35])('stops correcting past 20 degrees, where the far eye misreads, at %i degrees', (yaw) => {
    expect(scaleAt(yaw) / scaleAt(0)).toBeLessThan(1)
  })

  it('keeps the corrected size within the model\'s limits', () => {
    const straight = scaleAt(0)
    expect(scaleAt(18, { scaleLimits: { min: 0.1, max: straight * 0.985 } })).toBeCloseTo(straight * 0.985, 5)
  })
})
