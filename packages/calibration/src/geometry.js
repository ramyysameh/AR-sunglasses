import { segmentFrontFrame } from './frontFrame.js'

// NOTE: frontFrame.js imports computeBounds from this module, so these two form
// an import cycle. It is safe because every cross-reference is inside a
// function body (resolved at call time) and both are hoisted `export function`
// declarations. Keep it that way -- a top-level call to either during module
// evaluation would break the cycle at load time.

export function computeBounds(positions) {
  const min = { x: Infinity, y: Infinity, z: Infinity }
  const max = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (x < min.x) min.x = x
    if (y < min.y) min.y = y
    if (z < min.z) min.z = z
    if (x > max.x) max.x = x
    if (y > max.y) max.y = y
    if (z > max.z) max.z = z
  }
  const size = { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z }
  const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 }
  return { min, max, size, center }
}

// Voxel-occupancy mirror symmetry about the X=0 plane: bucket vertices into a
// coarse grid and measure the fraction whose X-mirror voxel is unoccupied.
// 0 = every occupied region has a mirror across X=0 (symmetric); grows toward 1
// as geometry lacks a mirror counterpart. Tessellation-independent (vertex-count
// differences collapse into the same voxel) and scale-invariant (voxel ~ width/32).
export function measureSymmetryDeviation(positions, band = null) {
  const front = band ?? segmentFrontFrame(positions)
  const { size } = computeBounds(positions)
  const width = size.x || 1
  const voxel = Math.max(width / 32, 1e-9)
  const key = (x, y, z) =>
    `${Math.round(x / voxel)},${Math.round(y / voxel)},${Math.round(z / voxel)}`

  const occupied = new Set()
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i + 2] < front.frontZMin) continue
    occupied.add(key(positions[i], positions[i + 1], positions[i + 2]))
  }

  let mismatched = 0
  let count = 0
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i + 2] < front.frontZMin) continue
    count += 1
    if (!occupied.has(key(-positions[i], positions[i + 1], positions[i + 2]))) {
      mismatched += 1
    }
  }
  return count ? mismatched / count : 0
}

// The frame front's X extent, measured within the segmented band. On a real
// frame the old "front 25% of the Z range" rule spans ~39mm and swallows the
// temple flare, over-measuring GRIPZ by 15mm -- and that value feeds
// frameWidthMeters, the denominator of the runtime fit scale.
export function measureFrontWidth(positions, band = null) {
  const front = band ?? segmentFrontFrame(positions)
  let minX = Infinity
  let maxX = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i + 2] >= front.frontZMin) {
      minX = Math.min(minX, positions[i])
      maxX = Math.max(maxX, positions[i])
    }
  }
  const width = maxX - minX
  return Number.isFinite(width) ? wrappedFrontWidth(positions, width, front.frontZMin) ?? width : 0
}

// How far back a wrapped front can reach, as a share of the model's width.
const WRAP_DEPTH = 0.2
// On 70 models the front was at most 11% wider than its densest slice, except on
// seven wrapped shields: 17% to 61%.
const WRAP_MIN_GROWTH = 1.15
// What lies outside the slice, as a share of the front's height: 53% or more on
// those shields, where it is lens. Arms are thin.
const WRAP_MIN_HEIGHT = 0.4

// The density cliff comes too early on a shield that wraps around the face: its
// ends sit 15-30mm behind the middle, and the slice stops before them. One 153mm
// frame measured 95mm, so it was drawn far too big. Returns null for other frames.
function wrappedFrontWidth(positions, width, sliceRear) {
  const { max, center, size } = computeBounds(positions)
  if (size.x <= width * WRAP_MIN_GROWTH) return null
  const from = max.z - size.x * WRAP_DEPTH
  const front = { left: Infinity, right: -Infinity, low: Infinity, high: -Infinity }
  const outside = { low: Infinity, high: -Infinity }
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]]
    if (z < from) continue
    front.left = Math.min(front.left, x)
    front.right = Math.max(front.right, x)
    front.low = Math.min(front.low, y)
    front.high = Math.max(front.high, y)
    if (z >= sliceRear || Math.abs(x - center.x) <= width / 2) continue
    outside.low = Math.min(outside.low, y)
    outside.high = Math.max(outside.high, y)
  }
  const wrapped = front.right - front.left
  const isLens = outside.high - outside.low >= (front.high - front.low) * WRAP_MIN_HEIGHT
  return wrapped > width * WRAP_MIN_GROWTH && isLens ? wrapped : null
}

// Hinges = the outermost front-slab vertex on each side. Certainty rises with how
// far the mesh extends rearward (−Z) past the front slab ON BOTH sides — a single
// arm, an off-axis rear spike, or a flat front all score low, since real eyewear
// has two temple arms. Distinguishing genuine thin arms from an unusually deep
// front slab is left to A2 tuning against real GLBs.
export function detectTemples(positions) {
  const { min, max } = computeBounds(positions)
  const zRange = max.z - min.z || 1
  const zThreshold = max.z - zRange * 0.25
  let left = null
  let right = null
  let leftRearDepth = 0
  let rightRearDepth = 0
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (z >= zThreshold) {
      if (x < 0 && (left === null || x < left.x)) left = { x, y, z }
      if (x > 0 && (right === null || x > right.x)) right = { x, y, z }
    }
    const rear = zThreshold - z
    if (rear > 0) {
      if (x < 0) leftRearDepth = Math.max(leftRearDepth, rear)
      else if (x > 0) rightRearDepth = Math.max(rightRearDepth, rear)
    }
  }
  const bothArms = Math.min(leftRearDepth, rightRearDepth)
  const certainty = Math.max(0, Math.min(1, bothArms / (zRange * 0.5)))
  return {
    leftHinge: left ?? { x: 0, y: 0, z: 0 },
    rightHinge: right ?? { x: 0, y: 0, z: 0 },
    certainty,
  }
}
