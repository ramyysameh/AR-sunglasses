import { describe, it, expect } from 'vitest'
import { Document } from '@gltf-transform/core'
import { normalizeModel } from '../src/normalizer.js'
import { calibrate } from '../src/calibrator.js'
import { MODELING_SPEC } from '../src/spec.js'

/**
 * A front 145 mm wide whose lenses are `height` mm tall and centred on y = 0, with
 * arms from the hinges and the AR_bridge tag `nose` mm above the lens middle.
 */
function frame({ height, nose, unit = 0.001, armY = 0 }) {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene()
  const top = height / 2
  const points = []
  // Two lens outlines on a front that wraps back 12 mm towards the hinges.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI
      const x = 40 + 32.5 * Math.cos(a)
      points.push(side * x, top * Math.sin(a), -12 * (x / 72.5) ** 2)
    }
    for (let z = -12; z >= -150; z -= 6) points.push(side * 72.5, armY, z)
  }
  points.push(-7, 8, 0, 7, 8, 0, 0, 9, 0)
  const accessor = doc.createAccessor().setType('VEC3').setArray(new Float32Array(points.map((v) => v * unit))).setBuffer(buffer)
  scene.addChild(doc.createNode('Frame').setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', accessor))))
  const tag = (name, at) => scene.addChild(doc.createNode(name).setTranslation(at.map((v) => v * unit)))
  tag('AR_bridge', [0, nose, -3])
  tag('AR_hinge_L', [-70, 5, -12])
  tag('AR_hinge_R', [70, 5, -12])
  return doc
}

/** Where the nose point ends up, in mm above the lens middle on a 145 mm front. */
function noseHeight(options) {
  const { doc, scale } = normalizeModel(frame(options), MODELING_SPEC)
  const { fitMetadata: fit } = calibrate(doc, MODELING_SPEC, { modelScale: scale })
  // The lenses are centred on the whole model here, so its middle is theirs.
  return { above: ((fit.bridgeAnchor.y - fit.modelBoundsCenter.y) * 145) / fit.frameWidthMeters, fit }
}

describe('nose point of a tagged model', () => {
  it.each([
    ['ski goggles tagged at the nose cut-out', { height: 87, nose: -30 }],
    ['ski goggles tagged a little higher', { height: 80, nose: -13 }],
    ['a frame tagged on its top bar', { height: 49, nose: 20.8 }],
    ['a small frame tagged on its top bar', { height: 44, nose: 19.5 }],
  ])('uses the usual height for %s', (_, options) => {
    expect(noseHeight(options).above).toBeCloseTo(7.5, 1)
  })

  it.each([
    ['the most common height', { height: 50, nose: 7.6 }],
    ['the highest normal one', { height: 42, nose: 14.1 }],
    ['the lowest normal one', { height: 57, nose: -4.3 }],
    ['a tall shield', { height: 88, nose: 1.1 }],
    ['a slim frame', { height: 27, nose: 5 }],
  ])('keeps the tag at %s', (_, options) => {
    expect(noseHeight(options).above).toBeCloseTo(options.nose, 3)
  })

  it('changes only the height of the point', () => {
    const { fit } = noseHeight({ height: 87, nose: -30 })
    expect(fit.bridgeAnchor.x).toBeCloseTo(0, 6)
    expect(fit.bridgeAnchor.z - fit.frontFramePlaneZ).toBeCloseTo(-0.003 + 0.0002, 3)
    expect(fit.provenance.source).toBe('tagged')
  })

  it('works for a model that is not in metres', () => {
    expect(noseHeight({ height: 87, nose: -30, unit: 0.02 }).above).toBeCloseTo(7.5, 1)
    expect(noseHeight({ height: 50, nose: 7.6, unit: 0.02 }).above).toBeCloseTo(7.6, 3)
  })

  it('judges by the lenses, not by arms that sit high', () => {
    // Counting arms 45 mm up as lens would make this normal tag look far too low.
    const doc = frame({ height: 40, nose: -4, armY: 45 })
    const raw = normalizeModel(doc, MODELING_SPEC).doc
    const { fitMetadata } = calibrate(raw, MODELING_SPEC)
    expect((fitMetadata.leftHinge.y - fitMetadata.bridgeAnchor.y) * 1000).toBeCloseTo(9, 3)
  })
})
