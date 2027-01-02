import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { frontWidth } from '../../src/models/frontWidth.js'

/** A model whose points are given in mm: [x, y, z], front at the highest z. */
function model(points) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points.flat().map((mm) => mm / 1000)), 3))
  const root = new THREE.Group()
  root.add(new THREE.Mesh(geometry))
  return root
}
const both = (x, z) => [[-x, 0, z], [x, 0, z]]

describe('frontWidth', () => {
  it('measures a flat front', () => {
    expect(frontWidth(model([...both(70, 0), ...both(68, -140)])) * 1000).toBeCloseTo(140, 3)
  })

  // Calibration recorded such a sports frame as 95 mm: it reads only the front slice.
  it('includes the ends of a curved front, which sit further back', () => {
    expect(frontWidth(model([...both(20, 0), ...both(50, -10), ...both(76, -27), ...both(75, -140)])) * 1000).toBeCloseTo(152, 3)
  })

  it('leaves out arms that spread behind the front', () => {
    expect(frontWidth(model([...both(70, 0), ...both(80, -100)])) * 1000).toBeCloseTo(140, 3)
  })

  it('counts a part that is moved inside the model', () => {
    const root = model(both(70, 0))
    root.children[0].scale.setScalar(2)
    expect(frontWidth(root) * 1000).toBeCloseTo(280, 3)
  })

  it('has no answer for an empty model', () => {
    expect(frontWidth(new THREE.Group())).toBeNull()
  })
})
