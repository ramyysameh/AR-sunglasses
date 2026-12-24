import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { markLensParts } from '../../src/models/lensParts.js'

const solid = (name = '', o = {}) => Object.assign(new THREE.MeshPhysicalMaterial(o), { name })
const glass = (name = '') => solid(name, { transmission: 0.9 })

const part = (name, geometry, material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.position.set(x, y, z)
  return mesh
}
const lensShape = () => new THREE.CircleGeometry(0.024, 24)

/** A rim outline with two eye holes: 145 mm wide, like the front of a frame. */
const front = () => {
  const shape = new THREE.Shape([[-0.0725, -0.028], [0.0725, -0.028], [0.0725, 0.028], [-0.0725, 0.028]].map(([x, y]) => new THREE.Vector2(x, y)))
  for (const x of [-0.036, 0.036]) shape.holes.push(new THREE.Path().absarc(x, 0, 0.024, 0, Math.PI * 2, true))
  return new THREE.ExtrudeGeometry(shape, { depth: 0.004, bevelEnabled: false })
}
const temple = () => new THREE.BoxGeometry(0.004, 0.01, 0.14)

const lensNames = (...parts) => {
  const model = new THREE.Group()
  const frame = solid('Black')
  model.add(part('Temple_L', temple(), frame, -0.07, 0.01, -0.07), part('Temple_R', temple(), frame, 0.07, 0.01, -0.07), ...parts)
  markLensParts(model)
  const names = []
  model.traverse((o) => { if (o.userData.isLens) names.push(o.name) })
  return names
}
const pair = (name, material) => [part(`${name}_L`, lensShape(), material, -0.036), part(`${name}_R`, lensShape(), material, 0.036)]

describe('markLensParts, parts named after the lens', () => {
  it('takes a see-through one as a lens, whatever its shape', () => {
    expect(lensNames(part('Front', front(), solid()), ...pair('Lens', glass()))).toEqual(['Lens_L', 'Lens_R'])
    expect(lensNames(part('Front', front(), solid()), ...pair('Object', glass('Brown glass')))).toEqual(['Object_L', 'Object_R'])
  })

  it('takes a solid one that fills the eye opening: a mirror lens, or a gradient kept in the texture', () => {
    expect(lensNames(part('Front', front(), solid()), ...pair('Lens', solid('Mirror')))).toEqual(['Lens_L', 'Lens_R'])
    expect(lensNames(part('Front', front(), solid()), ...pair('Lens', solid('Gradient', { transparent: true })))).toEqual(['Lens_L', 'Lens_R'])
  })

  it('takes one solid part holding both lenses', () => {
    const both = new THREE.ShapeGeometry([-0.036, 0.036].map((x) => new THREE.Shape().absarc(x, 0, 0.024, 0, Math.PI * 2)))
    expect(lensNames(part('Front', front(), solid()), part('lenses', both, solid()))).toEqual(['lenses'])
  })

  it('leaves solid parts on or around the lens alone: seat, mount, printed logo', () => {
    const lenses = pair('Lens', glass())
    const seat = part('Frame', front(), solid('Dark lens seat'))
    const mount = part('LensMount', new THREE.BoxGeometry(0.003, 0.003, 0.003), solid(), 0.06)
    const print = part('Logo_1', new THREE.PlaneGeometry(0.012, 0.006), solid('Lens print'), 0.05, 0.01, 0.001)
    expect(lensNames(seat, mount, print, ...lenses)).toEqual(['Lens_L', 'Lens_R'])
  })

  it('takes the edge of a lens along with it, when made of the same material', () => {
    const gradient = solid('Gradient', { transparent: true })
    const edge = part('Lens_L_2', new THREE.RingGeometry(0.0235, 0.024, 24), gradient, -0.036)
    expect(lensNames(part('Front', front(), solid()), edge, ...pair('Lens', gradient))).toEqual(['Lens_L_2', 'Lens_L', 'Lens_R'])
  })

  it('does not read "sunglasses" as glass, or take a solid scan of the whole pair for a lens', () => {
    expect(lensNames(part('Sunglasses_Front', front(), solid('Glasses')), ...pair('Lens', glass()))).toEqual(['Lens_L', 'Lens_R'])
    const model = new THREE.Group().add(part('smoke_lens_sunglasses', new THREE.BoxGeometry(0.145, 0.05, 0.15), solid()))
    markLensParts(model)
    expect(model.children[0].userData.isLens).toBe(false)
  })
})

describe('markLensParts, no part named after the lens', () => {
  it('finds see-through parts that fill the eye openings, not a see-through frame or nose pads', () => {
    const clear = glass('Crystal')
    const pad = part('Pad', new THREE.SphereGeometry(0.004), clear, 0.01, -0.01, -0.005)
    expect(lensNames(part('Object_1', front(), clear), pad, ...pair('Object_2', glass('Material.002')))).toEqual(['Object_2_L', 'Object_2_R'])
  })

  it('finds solid parts sitting inside a rim', () => {
    expect(lensNames(part('Object_1', front(), solid()), ...pair('Object_2', solid('Material.002')))).toEqual(['Object_2_L', 'Object_2_R'])
  })

  it('finds rimless lenses that keep their see-through in the texture', () => {
    expect(lensNames(part('Bridge', new THREE.BoxGeometry(0.02, 0.004, 0.004), solid()), ...pair('Object_2', solid('', { transparent: true })))).toEqual(['Object_2_L', 'Object_2_R'])
  })

  it('takes no solid part along when there are see-through lenses', () => {
    const gasket = part('Object_3', new THREE.PlaneGeometry(0.13, 0.05), solid(), 0, 0, -0.002)
    expect(lensNames(part('Object_1', front(), solid()), gasket, ...pair('Object_2', glass()))).toEqual(['Object_2_L', 'Object_2_R'])
  })

  it('leaves a strap behind the head alone', () => {
    const strap = part('Object_3', new THREE.PlaneGeometry(0.12, 0.03), solid(), 0, 0, -0.135)
    expect(lensNames(part('Object_1', front(), solid()), strap, ...pair('Object_2', solid()))).toEqual(['Object_2_L', 'Object_2_R'])
  })

  it('leaves a solid front with no rim around it alone, since it may carry the frame', () => {
    expect(lensNames(part('Object_1', new THREE.BoxGeometry(0.14, 0.05, 0.004), solid()))).toEqual([])
  })

  it('does not go by shape when there is a named lens', () => {
    expect(lensNames(part('Front', front(), solid()), part('Insert', new THREE.PlaneGeometry(0.12, 0.04), glass('Rear optical insert')), ...pair('Lens', glass()))).toEqual(['Lens_L', 'Lens_R'])
  })
})

describe('markLensParts, materials', () => {
  it('gives lenses their own material when the frame uses the same one, or the frame turns see-through too', () => {
    const shared = solid('Black')
    const frame = part('Front', front(), shared)
    const [left, right] = pair('Lens', shared)
    markLensParts(new THREE.Group().add(frame, left, right, part('Temple', temple(), shared, 0.07, 0, -0.07)))
    expect(frame.material).toBe(shared)
    expect(left.material).not.toBe(shared)
    expect(right.material).toBe(left.material)
  })

  it('keeps the material when only lenses use it', () => {
    const own = glass()
    const [left, right] = pair('Lens', own)
    markLensParts(new THREE.Group().add(part('Front', front(), solid()), left, right))
    expect(left.material).toBe(own)
    expect(right.material).toBe(own)
  })
})
