import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { applyNearArmClip, applySplay, buildHinges, findHook } from '../../src/models/templeHinge.js'
import { splitTriangles } from '../../src/models/templeSplit.js'

const EAR = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.09)
const BEHIND = new THREE.Plane(new THREE.Vector3(0, 0, -1), -0.09)
const END = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.1)

function tube(points, radius = 0.002) {
  const path = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)))
  return new THREE.TubeGeometry(path, 60, radius, 6, false)
}

function merged(...geometries) {
  const positions = []
  for (const geometry of geometries) positions.push(...geometry.toNonIndexed().attributes.position.array)
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return out
}

function frame(parts) {
  const root = new THREE.Group()
  const front = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.05, 0.008), new THREE.MeshStandardMaterial())
  front.name = 'Frame'
  root.add(front)
  for (const [name, geometry] of parts) {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
    mesh.name = name
    root.add(mesh)
  }
  return root
}

const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)
const ridesOnArm = (root, name) => {
  let found = false
  root.traverse((o) => {
    if (!o.isMesh || !o.name.startsWith(name)) return
    for (let p = o.parent; p; p = p.parent) if (/^templeHinge/.test(p.name)) found = true
  })
  return found
}
const extent = (meshes) => {
  const bounds = new THREE.Box3()
  for (const mesh of meshes) bounds.expandByObject(mesh, true)
  return bounds
}

describe('a goggle strap that meets behind the head', () => {
  // Out at the hinge, round the back, ending on the centre line.
  const strap = (s) => tube([[s * 0.072, 0, -0.004], [s * 0.076, 0, -0.08], [s * 0.05, 0, -0.16], [0, 0, -0.18]])
  const goggles = () => frame([
    ['Temple_L', strap(-1)], ['Temple_R', strap(1)],
    ['Logo_1', box(0.001, 0.01, 0.02, -0.079, 0, -0.07)], ['Logo_2', box(0.001, 0.01, 0.02, 0.079, 0, -0.07)],
  ])

  it('rides as the arm, together with the logo printed on it', () => {
    const root = goggles()
    expect(buildHinges(root).map((h) => h.side)).toEqual([-1, 1])
    for (const name of ['Temple_L', 'Temple_R', 'Logo_1', 'Logo_2']) expect(ridesOnArm(root, name), name).toBe(true)
    expect(ridesOnArm(root, 'Frame')).toBe(false)
  })

  it('still ignores the names when they only cover hinge pins at the front', () => {
    const root = frame([
      ['Hinge_L', box(0.003, 0.003, 0.003, -0.07, 0, -0.005)], ['Hinge_R', box(0.003, 0.003, 0.003, 0.07, 0, -0.005)],
      ['Branche_L', box(0.004, 0.01, 0.14, -0.072, 0, -0.075)], ['Branche_R', box(0.004, 0.01, 0.14, 0.072, 0, -0.075)],
    ])
    buildHinges(root)
    expect(ridesOnArm(root, 'Branche_L')).toBe(true)
  })
})

describe('a badge near the hinge', () => {
  // A leather side piece belongs to the front and stands beside the arm.
  const shielded = (logo, x = 0.067) => frame([
    ['Temple_L', box(0.004, 0.004, 0.13, -0.072, 0, -0.07)], ['Temple_R', box(0.004, 0.004, 0.13, 0.072, 0, -0.07)],
    ['Shield', merged(box(0.002, 0.05, 0.04, -x, 0, -0.024), box(0.002, 0.05, 0.04, x, 0, -0.024))],
    ['Logo_1', logo],
  ])

  it('stays with the side piece it is printed on', () => {
    const root = shielded(box(0.001, 0.016, 0.01, -0.0685, -0.012, -0.03))
    buildHinges(root)
    expect(ridesOnArm(root, 'Temple_L')).toBe(true)
    expect(ridesOnArm(root, 'Logo_1')).toBe(false)
  })

  it('stays there even when the arm has triangles with no area, as some uploads do', () => {
    const root = shielded(box(0.001, 0.016, 0.01, -0.0685, -0.012, -0.03))
    const arm = root.getObjectByName('Temple_L')
    const flat = new THREE.BufferGeometry()
    flat.setAttribute('position', new THREE.Float32BufferAttribute([-0.072, 0, -0.01, -0.072, 0, -0.01, -0.072, 0, -0.06], 3))
    arm.geometry = merged(flat, arm.geometry)
    buildHinges(root)
    expect(ridesOnArm(root, 'Logo_1')).toBe(false)
  })

  it('rides with the arm when arm and side piece are too close together to tell', () => {
    // A millimetre between them, and hinge hardware in it.
    const root = shielded(box(0.0001, 0.003, 0.01, -0.0691, 0, -0.03), 0.068)
    buildHinges(root)
    expect(ridesOnArm(root, 'Logo_1')).toBe(true)
  })

  it('rides with the arm when it touches both', () => {
    const root = shielded(box(0.005, 0.003, 0.01, -0.0695, 0, -0.03))
    buildHinges(root)
    expect(ridesOnArm(root, 'Logo_1')).toBe(true)
  })

  it('rides with the arm when it is printed on the arm', () => {
    const root = shielded(box(0.001, 0.003, 0.01, -0.0745, 0, -0.03))
    buildHinges(root)
    expect(ridesOnArm(root, 'Logo_1')).toBe(true)
  })
})

describe('both arms modelled as one part', () => {
  const pair = () => merged(box(0.004, 0.01, 0.14, -0.072, 0, -0.072), box(0.004, 0.01, 0.14, 0.0725, 0, -0.072))

  it('opens each arm on its own side', () => {
    const root = frame([['Temple', pair()]])
    const hinges = buildHinges(root)
    expect(hinges.map((h) => h.side)).toEqual([-1, 1])
    for (const hinge of hinges) {
      const { min, max } = extent(hinge.meshes)
      expect(Math.sign(min.x)).toBe(hinge.side)
      expect(Math.sign(max.x)).toBe(hinge.side)
    }
    applySplay(hinges, 0.2)
    root.updateMatrixWorld(true)
    expect(extent(hinges[0].meshes).min.x).toBeLessThan(-0.085)
    expect(extent(hinges[1].meshes).max.x).toBeGreaterThan(0.085)
  })
})

describe('splitTriangles', () => {
  it('sorts whole triangles, losing none and moving none', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1, 2, 1, 1)
    const { yes, no } = splitTriangles(geometry, (x) => x > 0)
    expect(yes.attributes.position.count + no.attributes.position.count).toBe(geometry.index.count)
    expect(yes.attributes.uv.count).toBe(yes.attributes.position.count)
    yes.computeBoundingBox()
    no.computeBoundingBox()
    expect(yes.boundingBox.max.x).toBe(0.5)
    expect(no.boundingBox.min.x).toBe(-0.5)
  })
})

describe('an ear hook that curls forward again', () => {
  // Back along the ear, down behind it, and forward under it, as a cable temple is.
  const cable = (s) => tube([
    [s * 0.072, 0, -0.004], [s * 0.073, 0, -0.06], [s * 0.073, -0.002, -0.1],
    [s * 0.072, -0.018, -0.118], [s * 0.071, -0.034, -0.1], [s * 0.071, -0.037, -0.06],
  ])
  const plain = (s) => tube([[s * 0.072, 0, -0.004], [s * 0.073, 0, -0.09], [s * 0.071, -0.03, -0.14]])

  /** Every arm point that the near-side draw puts in front of the head. */
  const lifted = (root, hinges) => {
    root.updateMatrixWorld(true)
    const out = []
    const v = new THREE.Vector3()
    root.traverse((o) => {
      if (!o.isMesh || o.name === 'Frame' || o.visible === false || !(o.renderOrder < -1)) return
      const a = o.geometry.attributes.position
      for (let i = 0; i < a.count; i += 1) {
        v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld)
        if ((o.material.clippingPlanes ?? []).every((p) => p.distanceToPoint(v) >= 0)) out.push(v.clone())
      }
    })
    return out
  }

  it('never draws the tip over the cheek', () => {
    const root = frame([['Temple_L', cable(-1)], ['Temple_R', cable(1)]])
    const hinges = buildHinges(root)
    applyNearArmClip(hinges, -1, EAR, BEHIND, END)
    const points = lifted(root, hinges)
    expect(points.length).toBeGreaterThan(50)
    expect(Math.min(...points.map((p) => p.y))).toBeGreaterThan(-0.01)
  })

  it('leaves the tip whole while neither arm is lifted', () => {
    const root = frame([['Temple_L', cable(-1)], ['Temple_R', cable(1)]])
    const hinges = buildHinges(root)
    applyNearArmClip(hinges, -1, EAR, BEHIND, END)
    applyNearArmClip(hinges, 0, null, null)
    let low = 0
    root.traverse((o) => {
      if (!o.isMesh || !o.visible || o.name === 'Frame') return
      expect(o.material.clippingPlanes?.length ?? 0).toBe(0)
      low = Math.min(low, new THREE.Box3().setFromObject(o, true).min.y)
    })
    expect(low).toBeLessThan(-0.035)
  })

  it('is not mistaken for an ordinary bent tip, which stays one piece', () => {
    const root = frame([['Temple_L', plain(-1)], ['Temple_R', plain(1)]])
    expect(buildHinges(root).every((h) => h.hooks.length === 0)).toBe(true)
  })

  it('is not mistaken for a two-bar arm, whose lower bar starts at the hinge', () => {
    const bars = (s) => merged(
      tube([[s * 0.072, 0, -0.004], [s * 0.073, 0, -0.13]]), tube([[s * 0.072, -0.02, -0.004], [s * 0.073, -0.02, -0.13]]))
    const root = frame([['Temple_L', bars(-1)], ['Temple_R', bars(1)]])
    expect(buildHinges(root).every((h) => h.hooks.length === 0)).toBe(true)
  })

  it('finds nothing in an arm with no points', () => {
    expect(findHook([], 0, -0.1)).toBe(null)
  })
})
