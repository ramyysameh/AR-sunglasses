import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { FaceFitSolver } from '../../src/fit/FaceFitSolver.js'
import { PD_MIN_SAMPLES } from '../../src/fit/pupillaryDistance.js'
import { RenderLoop } from '../../src/core/RenderLoop.js'

const PD = 60
const EYES_Z = -0.5

// A person whose eyes really are 60 mm apart, seen by the camera the solver assumes.
function solve(model, { trueSize = true, pdMm = PD, fileWidthMeters } = {}) {
  const camera = new THREE.PerspectiveCamera(45.24, 720 / 1280, 0.001, 1000)
  camera._videoW = 720
  camera._videoH = 1280
  const see = (x, y) => {
    const p = new THREE.Vector3(x, y, EYES_Z).project(camera)
    return { x: (1 - p.x) / 2, y: (1 - p.y) / 2, z: 0 }
  }
  const half = pdMm / 2000
  const anchorPoints = {
    leftTemple: see(-0.07, 0), rightTemple: see(0.07, 0), leftCheek: see(-0.06, -0.04), rightCheek: see(0.06, -0.04),
    leftIris: see(-half, 0), rightIris: see(half, 0), irisCenter: see(0, 0),
    bridgeCenter: see(0, 0), bridgeTop: see(0, 0.01), browCenter: see(0, 0.03), noseTip: see(0, -0.03),
  }
  const solver = new FaceFitSolver({ trueSize })
  for (let i = 0; trueSize && i < PD_MIN_SAMPLES; i += 1) solver._pd.add({ pdMm })
  const solution = solver.solve({
    pose: { anchorPoints, faceMetrics: { weightedFaceSpan: 0.2 } },
    faceMatrix: new THREE.Matrix4().setPosition(0, 0, EYES_Z),
    scanProfile: { isReady: true, profile: null },
    skuFitMetadata: { frameWidthMeters: 0.149, scaleLimits: { min: 0.6, max: 1.6 }, ...model },
    camera,
    fileWidthMeters,
  })
  // How wide the frame is next to the eyes, in the eyes' own plane.
  const eyes = Math.abs(solution.anchorWorldPoints.leftIris.x - solution.anchorWorldPoints.rightIris.x)
  const fileWidth = fileWidthMeters ?? model.frameWidthMeters ?? 0.149
  return { scale: solution.glassesTransform.scale, widthMm: (fileWidth * solution.glassesTransform.scale * pdMm) / eyes }
}

describe('real size (?truesize=1)', () => {
  it.each([128, 137, 148])('draws a %i mm frame %i mm wide on the face', (frameWidthMm) => {
    expect(solve({ frameWidthMm }).widthMm).toBeCloseTo(frameWidthMm, 1)
  })

  it('does not care what width the file claims', () => {
    expect(solve({ frameWidthMm: 137, frameWidthMeters: 0.149 }).widthMm)
      .toBeCloseTo(solve({ frameWidthMm: 137, frameWidthMeters: 0.108 }).widthMm, 1)
  })

  // Calibration recorded a 153 mm sports frame as 95 mm.
  it('goes by the width measured in the file, not the recorded one', () => {
    expect(solve({ frameWidthMm: 137, frameWidthMeters: 0.095 }, { fileWidthMeters: 0.153 }).widthMm).toBeCloseTo(137, 1)
  })

  it('does not use the measured width for the normal fit', () => {
    expect(solve({}, { trueSize: false, fileWidthMeters: 0.2 }).scale).toBe(solve({}, { trueSize: false }).scale)
  })

  it('draws the widest frame on the narrowest eyes without being cut short by the limits', () => {
    expect(solve({ frameWidthMm: 180 }, { pdMm: 52 }).widthMm).toBeCloseTo(180, 1)
  })

  // Calibration centres such a model's limits on its own huge units.
  it('sizes a model built 3 units wide like any other', () => {
    const limits = { min: (0.14 / 3) * 0.1, max: (0.14 / 3) * 8 }
    expect(solve({ frameWidthMm: 137, frameWidthMeters: 3, scaleLimits: limits }).widthMm).toBeCloseTo(137, 1)
  })

  it('keeps the normal fit when no width was typed', () => {
    expect(solve({ frameWidthMm: null }).scale).toBe(solve({ frameWidthMm: null }, { trueSize: false }).scale)
  })

  it('leaves the normal try-on alone when a width was typed', () => {
    expect(solve({ frameWidthMm: 130 }, { trueSize: false }).scale).toBe(solve({}, { trueSize: false }).scale)
  })
})

describe('size sliders at real size', () => {
  const drawn = (trueSize, frameWidthMm) => {
    const loop = Object.create(RenderLoop.prototype)
    Object.assign(loop, {
      glassesRoot: new THREE.Group(), faceFitSolver: new FaceFitSolver({ trueSize }), occlusionEnabled: false,
      modelConfig: { sizeMultiplier: 1.3, frameWidthMm }, _glassesScaleMultiplier: 1.5, _urlVerticalOffset: null,
      _applyGuardOpacity: () => true,
    })
    loop._applyTransform({ scale: 1, position: new THREE.Vector3(), quaternion: new THREE.Quaternion() })
    return loop.glassesRoot.scale.x
  }

  it('ignores them only when the frame is drawn at its real size', () => {
    expect(drawn(true, 137)).toBe(1)
    expect(drawn(true, null)).toBeCloseTo(1.95)
    expect(drawn(false, 137)).toBeCloseTo(1.95)
  })
})
