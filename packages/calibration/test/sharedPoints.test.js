import { describe, it, expect } from 'vitest'
import { Document } from '@gltf-transform/core'
import { normalizeModel } from '../src/normalizer.js'
import { calibrate } from '../src/calibrator.js'
import { MODELING_SPEC } from '../src/spec.js'

// Frame front 145 mm wide, top at y=+21 mm, bottom at -31 mm; temples back to -155 mm.
const FRAME = [
  -0.0725, 0.021, 0.003, 0.0725, 0.021, 0.003, 0, -0.031, 0.003,
  -0.0725, 0.014, -0.155, 0.0725, 0.014, -0.155, 0, -0.031, -0.008,
]
const TAGS = { AR_bridge: [0, 0.0088, -0.0027], AR_hinge_L: [-0.0707, 0.0089, -0.0078], AR_hinge_R: [0.0707, 0.0089, -0.0078] }

function newDoc() {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene()
  return {
    doc,
    points: (values) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(values)).setBuffer(buffer),
    mesh: (...lists) => lists.reduce((m, list) => m.addPrimitive(doc.createPrimitive().setAttribute('POSITION', list)), doc.createMesh()),
    node: (mesh, translation = [0, 0, 0], scale = [1, 1, 1]) => {
      const node = doc.createNode().setMesh(mesh).setTranslation(translation).setScale(scale)
      scene.addChild(node)
      return node
    },
    tags: (unit = 1) => {
      for (const [name, at] of Object.entries(TAGS)) scene.addChild(doc.createNode(name).setTranslation(at.map((v) => v * unit)))
    },
  }
}

function measure(doc) {
  const { doc: measured, scale } = normalizeModel(doc, MODELING_SPEC)
  return calibrate(measured, MODELING_SPEC, { modelScale: scale }).fitMetadata
}

/** One frame whose `parts` materials index one list of points, or have a copy each. */
function frame({ parts, shared, unit = 1, lift = 0 }) {
  const d = newDoc()
  const values = FRAME.map((v) => v * unit)
  const list = d.points(values)
  d.node(d.mesh(...Array.from({ length: parts }, () => (shared ? list : d.points(values)))), [0, lift, 0])
  d.tags(unit)
  return d.doc
}

// The engine draws the UNMODIFIED file, placed by bridgeAnchor - modelBoundsCenter,
// so measuring must not depend on how the file stores its points.
describe('parts that share one list of points', () => {
  it.each([
    ['in place', {}],
    ['on a node that is moved', { lift: 0.01 }],
    ['in units that are not metres', { unit: 20 }],
  ])('measures the same as when each part has its own copy: %s', (_, options) => {
    const own = measure(frame({ parts: 3, shared: false, ...options }))
    expect(measure(frame({ parts: 3, shared: true, ...options }))).toEqual(own)
  })

  it('pins the nose where the file has it, however many parts share', () => {
    const fit = measure(frame({ parts: 4, shared: true }))
    // 8.8 mm tag above the raw centre (21 - 31) / 2 = -5 mm. Was 21 mm more for
    // every extra part, which drew the frame that much too low.
    expect(fit.bridgeAnchor.y - fit.modelBoundsCenter.y).toBeCloseTo(0.0138, 5)
  })
})

describe('one shape used in two places', () => {
  const LENS = [0, 0.02, 0.004, 0.05, 0.02, 0.004, 0.025, -0.02, 0.004]
  const RIGHT = [0.01, 0, 0]
  const LEFT = [-0.01, 0, 0]
  const MIRROR = [-1, 1, 1]

  function lenses(kind) {
    const d = newDoc()
    d.node(d.mesh(d.points(FRAME)))
    const list = d.points(LENS)
    const mesh = d.mesh(list)
    const second = { sharedMesh: () => mesh, sharedPoints: () => d.mesh(list), own: () => d.mesh(d.points(LENS)) }[kind]()
    d.node(mesh, RIGHT)
    d.node(second, LEFT, MIRROR)
    d.tags()
    return d.doc
  }
  const extents = (doc) => {
    normalizeModel(doc, MODELING_SPEC)
    return doc.getRoot().listNodes().filter((n) => n.getMesh()).map((n) => {
      const a = n.getMesh().listPrimitives()[0].getAttribute('POSITION')
      return [...a.getMin([]), ...a.getMax([])].map((v) => Number(v.toFixed(6)))
    })
  }

  it.each(['sharedMesh', 'sharedPoints'])('measures each in its own place (%s)', (kind) => {
    const placed = extents(lenses(kind))
    expect(placed).toEqual(extents(lenses('own')))
    expect(placed[1].slice(0, 1)).toEqual([0.01])
    expect(placed[2][3]).toBe(-0.01)
  })
})
