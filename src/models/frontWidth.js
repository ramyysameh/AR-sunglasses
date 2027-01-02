import * as THREE from 'three'

/**
 * How far behind its front-most point a frame's front can reach, as a share of
 * the model's width: 30 mm on a 150 mm model, enough for a curved sports frame.
 */
const FRONT_DEPTH = 0.2

/**
 * The width of a model's front, edge to edge, in the model's own units.
 *
 * Calibration's frameWidthMeters reads only the densest front slice and misses
 * the ends of a curved front: 11 of 48 recent models were recorded more than 3%
 * too narrow, one 153 mm frame as 95 mm.
 *
 * @param {import('three').Object3D} model facing +Z, before it is placed on the face
 * @returns {number | null} null when the model has no points
 */
export function frontWidth(model) {
  const box = new THREE.Box3().setFromObject(model)
  if (box.isEmpty()) return null
  const from = box.max.z - (box.max.x - box.min.x) * FRONT_DEPTH
  const point = new THREE.Vector3()
  let min = Infinity
  let max = -Infinity
  model.traverse(({ geometry, matrixWorld }) => {
    const position = geometry?.attributes?.position
    for (let i = 0; i < (position?.count ?? 0); i += 1) {
      point.fromBufferAttribute(position, i).applyMatrix4(matrixWorld)
      if (point.z < from) continue
      min = Math.min(min, point.x)
      max = Math.max(max, point.x)
    }
  })
  return max > min ? max - min : null
}
