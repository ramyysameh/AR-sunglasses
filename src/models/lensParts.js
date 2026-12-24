/**
 * Decides which parts of a glasses model are its lenses.
 *
 * Lenses are drawn see-through; everything else keeps the look it was made
 * with. Going by the name alone got both wrong: a lens called "Object_4" was
 * drawn as part of the frame, and a lens seat, a lens mount or a logo printed
 * on the lens was faded like glass -- along with the whole frame, when it
 * shared the frame's material. Going by "is it see-through" alone does not work
 * either: crystal and translucent frames are see-through all the way round.
 *
 * So the shape settles it. A lens fills the middle of an eye opening, where a
 * rim, however see-through, has a hole.
 *
 * Expects the orientation the rest of the engine does: +Y up, front facing +Z.
 */
import * as THREE from 'three'

// "Smoke lens", "Glass_L", but not "Sunglasses" or "Glassy black".
const LENS_NAME = /lens|glass(?!es|y)/i

// Parts of the whole model's width. Over 298 live models the narrowest lens is
// 0.29 wide and the widest logo printed on one 0.16.
const MIN_LENS_WIDTH = 0.2
const MIN_LENS_HEIGHT = 0.1
// A part reaching this far back has the temples on it, so it is not just a lens.
const MAX_LENS_DEPTH = 0.5

const materialsOf = (mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean)

/** @param {THREE.Mesh} mesh */
export function hasLensName(mesh) {
  return LENS_NAME.test(mesh.name ?? '') || materialsOf(mesh).some((m) => LENS_NAME.test(m.name ?? ''))
}

const isSeeThrough = (mesh) =>
  materialsOf(mesh).some((m) => m.transmission > 0 || (m.transparent && m.opacity < 1))

/**
 * Whether any triangle of the mesh, seen from the front, covers the point.
 * Edges count: many lenses are a fan of triangles meeting exactly at the middle.
 */
function covers(mesh, x, y, slack) {
  const position = mesh.geometry.getAttribute('position')
  const index = mesh.geometry.getIndex()
  const count = index ? index.count : position.count
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  const corner = (out, i) => out.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld)
  const side = (p, q) => (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x)
  for (let i = 0; i + 2 < count; i += 3) {
    corner(a, i)
    corner(b, i + 1)
    corner(c, i + 2)
    const [ab, bc, ca] = [side(a, b), side(b, c), side(c, a)]
    if (Math.abs(ab + bc + ca) <= slack) continue // edge-on, covers nothing
    if (Math.min(ab, bc, ca) >= -slack || Math.max(ab, bc, ca) <= slack) return true
  }
  return false
}

/** Whether a part is the size of a lens, or of a pair, and has no hole where the eyes are. */
function fillsEyes(mesh, box, whole) {
  const width = whole.max.x - whole.min.x
  if (box.max.x - box.min.x < width * MIN_LENS_WIDTH) return false
  if (box.max.y - box.min.y < width * MIN_LENS_HEIGHT) return false
  if (box.max.z - box.min.z > (whole.max.z - whole.min.z) * MAX_LENS_DEPTH) return false
  if (box.max.z < (whole.min.z + whole.max.z) / 2) return false // a strap behind the head
  const middle = (whole.min.x + whole.max.x) / 2
  const y = (box.min.y + box.max.y) / 2
  // A pair, or a shield, is on both sides of the nose: look at each eye.
  const spansNose = box.min.x < middle - width * 0.1 && box.max.x > middle + width * 0.1
  const eyes = spansNose ? [(box.min.x + middle) / 2, (middle + box.max.x) / 2] : [(box.min.x + box.max.x) / 2]
  return eyes.every((x) => covers(mesh, x, y, width * width * 1e-10))
}

/**
 * Sets `userData.isLens` on every mesh. Must run before the lens materials are
 * changed: it reads how see-through they were made.
 *
 * @param {THREE.Object3D} model
 */
export function markLensParts(model) {
  model.updateMatrixWorld(true)
  /** @type {{ mesh: THREE.Mesh, box: THREE.Box3 }[]} */
  const parts = []
  model.traverse((node) => {
    const mesh = /** @type {THREE.Mesh} */ (node)
    if (mesh.isMesh) parts.push({ mesh, box: new THREE.Box3().setFromObject(mesh) })
  })
  const whole = parts.reduce((all, { box }) => all.union(box), new THREE.Box3())
  const fills = ({ mesh, box }) => fillsEyes(mesh, box, whole)

  const named = parts.filter(({ mesh }) => hasLensName(mesh))
  let lenses = named.filter((part) => isSeeThrough(part.mesh) || fills(part))
  // The rest of a lens made in several pieces, such as its edge.
  const lensMaterials = new Set(lenses.flatMap(({ mesh }) => materialsOf(mesh)))
  lenses = named.filter((part) => lenses.includes(part) || materialsOf(part.mesh).some((m) => lensMaterials.has(m)))
  if (!lenses.length) {
    // Nothing is named after the lens: go by shape. See-through parts first, also
    // when only their texture says how much. A solid one must sit inside a rim:
    // without one it may be a front with the frame and lenses in one piece.
    const filling = parts.filter(fills)
    const rims = parts.filter((part) => !filling.includes(part))
    const inRim = ({ box }) => rims.some((rim) =>
      rim.box.min.x <= box.min.x && rim.box.max.x >= box.max.x &&
      rim.box.min.y <= box.min.y && rim.box.max.y >= box.max.y)
    lenses = filling.filter(({ mesh }) => isSeeThrough(mesh) || materialsOf(mesh).some((m) => m.transparent))
    if (!lenses.length) lenses = filling.filter(inRim)
  }

  const lensMeshes = new Set(lenses.map(({ mesh }) => mesh))
  const others = new Set()
  for (const { mesh } of parts) {
    mesh.userData.isLens = lensMeshes.has(mesh)
    if (!mesh.userData.isLens) for (const material of materialsOf(mesh)) others.add(material)
  }

  // Making a lens see-through changes its material, so it must not be the
  // frame's as well. Lenses that shared one still do.
  const copies = new Map()
  const own = (material) => {
    if (!others.has(material)) return material
    if (!copies.has(material)) copies.set(material, material.clone())
    return copies.get(material)
  }
  for (const mesh of lensMeshes) {
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material)
  }
}
