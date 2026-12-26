import { mergedPositions } from './glbAccess.js'
import { computeBounds } from './geometry.js'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

// Typical adult eyewear frame front width. Non-metre-scale models are rescaled to
// this so every downstream measurement and anchor comes out in real-world metres.
const CANONICAL_FRONT_WIDTH_M = 0.145
// A frame front width outside this metre range means the model was authored in a
// non-metre coordinate space (e.g. a raw ~3-unit Blender-scene export) rather than
// real-world metres, and must be rescaled before the fit solver reads its anchors.
const REAL_WORLD_MIN_WIDTH = 0.03
const REAL_WORLD_MAX_WIDTH = 0.5

function transformPoint(m, x, y, z) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ]
}

// Parts may index one shared list of points: several materials on one mesh, or one
// shape placed twice. Every step below moves points, so it has to visit each LIST
// once. Visiting each part moved a shared list once per part: the recenter then put
// modelBoundsCenter that many times too low, and the engine drew the frame 3 to 67 mm
// down the face on four real models.
function pointLists(meshes) {
  const lists = new Set()
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      const acc = prim.getAttribute('POSITION')
      if (acc) lists.add(acc)
    }
  }
  return lists
}

// Give every node its own points, so that one shape placed twice (a mirrored lens)
// can be baked into both places. Parts of the same node keep sharing.
function separateNodes(doc) {
  const meshes = new Set()
  const lists = new Set()
  for (const node of doc.getRoot().listNodes()) {
    let mesh = node.getMesh()
    if (!mesh) continue
    if (meshes.has(mesh)) {
      mesh = mesh.clone()
      for (const prim of mesh.listPrimitives()) mesh.swap(prim, prim.clone())
      node.setMesh(mesh)
    }
    meshes.add(mesh)
    const copies = new Map()
    for (const prim of mesh.listPrimitives()) {
      const acc = prim.getAttribute('POSITION')
      if (!acc || !lists.has(acc)) continue
      if (!copies.has(acc)) copies.set(acc, acc.clone())
      prim.setAttribute('POSITION', copies.get(acc))
    }
    for (const acc of pointLists([mesh])) lists.add(acc)
  }
}

// Bake each mesh node's world transform into its vertex data so all downstream
// geometry reads one consistent space and node transforms are identity. Handles the
// flat (direct scene-child) node layout the modeling spec expects and that exported
// eyewear GLBs use; deeply-nested rigs would need a full scene-graph flatten (A2).
function bakeNodeTransforms(doc) {
  let baked = false
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const m = node.getWorldMatrix()
    if (m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-9)) continue
    for (const acc of pointLists([mesh])) {
      const arr = acc.getArray().slice()
      for (let i = 0; i < arr.length; i += 3) {
        const [x, y, z] = transformPoint(m, arr[i], arr[i + 1], arr[i + 2])
        arr[i] = x
        arr[i + 1] = y
        arr[i + 2] = z
      }
      acc.setArray(arr)
    }
    node.setTranslation([0, 0, 0])
    node.setRotation([0, 0, 0, 1])
    node.setScale([1, 1, 1])
    baked = true
  }
  return baked
}

// Move the AR_* anchor tags to the scene root at their world position.
//
// Every later step treats the tags as scene children read by LOCAL translation:
// rescale and recenter shift only top-level non-mesh nodes, and tagReader reads
// getTranslation(). Create with AI emits trimesh/pygltflib files where the meshes
// AND the tags sit under one non-mesh root ("world"). The recenter then moved that
// root, not the tags, so bridgeAnchor stayed in the raw frame while
// modelBoundsCenter (from the baked vertices) moved with the frame top -- the
// engine, which places the frame by their difference, drew it that much low
// (21 mm on a measured round frame). Nested tags also missed the rescale.
//
// Lifting them first puts the tags in the same space as the baked vertices, so the
// existing steps handle them correctly. Only the measured doc changes: the stored
// GLB is the merchant's original file.
function liftAnchorTags(doc, spec) {
  const scene = doc.getRoot().listScenes()[0]
  if (!scene || !spec?.tagNames) return false
  let lifted = false
  for (const name of Object.values(spec.tagNames)) {
    const node = doc.getRoot().listNodes().find((n) => n.getName() === name)
    const parent = node?.getParentNode()
    if (!node || !parent) continue // missing, or already a scene child
    const world = node.getWorldTranslation()
    parent.removeChild(node)
    scene.addChild(node)
    node.setTranslation([world[0], world[1], world[2]])
    node.setRotation([0, 0, 0, 1])
    node.setScale([1, 1, 1])
    lifted = true
  }
  return lifted
}

// X extent of the front slab (the frame front), used both to measure real-world
// scale and to recenter the bridge to x=0.
function frontSlabX(positions) {
  const { min, max } = computeBounds(positions)
  const frontZThreshold = max.z - (max.z - min.z) * 0.25
  let frontMinX = Infinity
  let frontMaxX = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i + 2] >= frontZThreshold) {
      frontMinX = Math.min(frontMinX, positions[i])
      frontMaxX = Math.max(frontMaxX, positions[i])
    }
  }
  return { min: frontMinX, max: frontMaxX }
}

// Uniformly scale the geometry and any anchor-tag translations so the frame front
// is real-world size. Without this, a model authored in a large coordinate space
// yields anchors (bridge pivot, hinge points) that are off by the model's scale
// factor — and the fit solver, which treats them as metre offsets, mis-places and
// mis-tracks the frame.
//
// Returns the factor applied, or 1 when the model was already in metres. The
// caller records it as fitMetadata.modelScale so the engine can apply the same
// factor to the UNMODIFIED file it serves.
function rescaleToRealWorld(doc, positions) {
  const slab = frontSlabX(positions)
  const width = slab.max - slab.min
  if (!(width > 0) || (width >= REAL_WORLD_MIN_WIDTH && width <= REAL_WORLD_MAX_WIDTH)) {
    return 1
  }
  const s = CANONICAL_FRONT_WIDTH_M / width
  for (const acc of pointLists(doc.getRoot().listMeshes())) {
    const arr = acc.getArray().slice()
    for (let i = 0; i < arr.length; i++) arr[i] *= s
    acc.setArray(arr)
  }
  // Anchor tags are non-mesh nodes; scale their translation to track the geometry.
  for (const node of doc.getRoot().listScenes()[0].listChildren()) {
    if (node.getMesh()) continue
    const t = node.getTranslation()
    node.setTranslation([t[0] * s, t[1] * s, t[2] * s])
  }
  return s
}

export function normalizeModel(doc, spec) {
  const transforms = []
  let scale = 1
  if (liftAnchorTags(doc, spec)) transforms.push('lift-anchors')
  separateNodes(doc)
  if (bakeNodeTransforms(doc)) transforms.push('flatten')
  let positions = mergedPositions(doc)
  if (positions.length === 0) return { doc, transforms, scale }

  scale = rescaleToRealWorld(doc, positions)
  if (scale !== 1) {
    transforms.push('rescale')
    positions = mergedPositions(doc)
  }

  const { max } = computeBounds(positions)
  // Front slab X-center → 0; bridge-top (max.y at front) → y 0; front plane keeps +z.
  const { min: frontMinX, max: frontMaxX } = frontSlabX(positions)
  const dx = -(frontMinX + frontMaxX) / 2
  const dy = -max.y
  const dz = 0

  if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
    // Non-mesh nodes (e.g. anchor tags) shift by translation so they stay aligned
    // with the recentered mesh. Mesh-bearing nodes are excluded here: their vertex
    // data gets the offset baked directly below, and bakeNodeTransforms already
    // reset their node transform to identity — bumping translation here would
    // double-apply the offset and break the identity invariant.
    for (const node of doc.getRoot().listScenes()[0].listChildren()) {
      if (node.getMesh()) continue
      const t = node.getTranslation()
      node.setTranslation([t[0] + dx, t[1] + dy, t[2] + dz])
    }
    // Bake the translation into positions too so downstream reads see it.
    for (const acc of pointLists(doc.getRoot().listMeshes())) {
      const arr = acc.getArray().slice()
      for (let i = 0; i < arr.length; i += 3) {
        arr[i] += dx
        arr[i + 1] += dy
        arr[i + 2] += dz
      }
      acc.setArray(arr)
    }
    transforms.push('recenter')
  }

  return { doc, transforms, scale }
}
