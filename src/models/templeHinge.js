/**
 * Opens the temple arms on their hinges so they clear the head.
 *
 * WHY THIS EXISTS. A frame's arms are modelled straight, at roughly the width of
 * the frame front. A head is wider than that: measured on one real model, the
 * arms sit 166 mm apart while the head is 190 mm across at its widest, so the
 * arms run INSIDE the skull from about 60 mm behind the frame front. The
 * occluder then does its job and hides them, and a merchant sees an arm that
 * stops dead just past the hinge.
 *
 * Real eyewear solves this physically: you put the glasses on and the temples
 * flex outward at the hinge. This does the same thing, and nothing more. Each
 * arm is reparented under a pivot placed at its own hinge and ROTATED as a rigid
 * body -- no vertex is moved relative to any other, so the merchant's geometry,
 * silhouette and detail survive exactly as modelled.
 *
 * That is the difference from the per-vertex clearance pass this replaces. That
 * one worked, but it rewrote the model to get there: 11.4% of one model's temple
 * vertices displaced by up to 27.6 mm.
 *
 * WHAT IS NOT ENFORCED. Only the span from the hinge back to the widest point of
 * the head -- the ear line. Behind that the arm is hooking in behind the ear and
 * BELONGS inside the head silhouette; that is what lets the occluder hide the
 * tip. Pushing the hook out too would trade this bug for the temple-tip bug.
 *
 * The solve is pure geometry and takes plain numbers, so the angle can be tested
 * without a renderer or a scene.
 */

import * as THREE from 'three'
import { cloneArmMaterial, isSeeThroughArm } from './seeThroughArm.js'
import { splitAtPlane, splitTriangles } from './templeSplit.js'

const TEMPLE_NAME = /temple|hinge/i

/** Fraction of the model's Z range treated as the frame front. */
const FRONT_SLAB_RATIO = 0.25

/**
 * Fraction of the model's half-width that a mesh's NEAREST-to-centre vertex must
 * exceed for the mesh to count as an arm.
 *
 * Deliberately the minimum |x| and not the maximum: the test is "every vertex of
 * this part is out at the side", true of an arm and false of anything belonging
 * to the front. A monolithic front mesh spans the full width, so its MAXIMUM |x|
 * looks exactly like an arm's -- and one real model ships its whole front as a
 * single `frame` mesh, which a max-based test happily selected.
 *
 * Measured on four real models, minimum |x| as a fraction of half-width:
 *   arms      0.58 .. 0.97      lenses   0.12 .. 0.18      bridges/pads ~0
 */
export const ARM_LATERAL_MIN_RATIO = 0.3

export function isTempleMesh(mesh) {
  return Boolean(mesh?.isMesh) && TEMPLE_NAME.test(`${mesh.name ?? ''} ${mesh.parent?.name ?? ''}`)
}

/**
 * Picks the arms out of a frame by where its parts sit, not what they are called.
 *
 * Two passes, because one fixed depth threshold cannot do it. A frame's Z range
 * is dominated by the arms -- on one real model they are 157 mm of a 158 mm span
 * -- so a "front quarter" line lands behind the actual front assembly and misses
 * anything mounted on the arm's front half:
 *
 *   front assembly (bridge, lenses, pads, mounts)   all end by z = -11.7
 *   arms (forepart, shaft, sleeve)                  -9.9 back to -156.9
 *   medallion, mounted on the arm                   -28.7 .. -22.1
 *   fixed 25% threshold                             -38.3   <- behind the medallion
 *
 * So seed on parts that unambiguously ARE arms -- lateral and reaching behind the
 * front quarter -- then take the frontmost seed point as the hinge line and admit
 * any lateral part behind it.
 */
export function selectArms(candidates, bounds) {
  const frontZ = bounds.maxZ - (bounds.maxZ - bounds.minZ) * FRONT_SLAB_RATIO
  const lateral = (c) => c.minAbsX > bounds.halfWidth * ARM_LATERAL_MIN_RATIO

  const seeds = candidates.filter((c) => lateral(c) && c.zBack < frontZ)
  if (!seeds.length) return []

  let hingeZ = -Infinity
  for (const seed of seeds) if (seed.zFront > hingeZ) hingeZ = seed.zFront

  return candidates.filter((c) => lateral(c) && c.zBack < hingeZ)
}

/**
 * True for a part that runs back from the front on one side of the head,
 * even if it then curves in to the centre line.
 *
 * A goggle strap does: it goes all the way round the back, so its nearest point
 * to the centre is AT the centre and selectArms, which asks for every vertex to
 * be out at the side, turned it down. That left the logo printed on it as the
 * only "arm" -- it was lifted over the face while the strap stayed inside the
 * head. Asked only of parts NAMED as arms; half of a frame front can look like this.
 */
function isStrap(c, bounds) {
  const frontZ = bounds.maxZ - (bounds.maxZ - bounds.minZ) * FRONT_SLAB_RATIO
  const across = Math.min(-c.minX, c.maxX)
  return c.zBack < frontZ && across < bounds.halfWidth * STRAP_OVERLAP_RATIO
}

/** How far past the centre line a strap's end may reach, as a fraction of the half-width. */
const STRAP_OVERLAP_RATIO = 0.05

/**
 * The parts riding on arms that were picked by NAME: logos, tip inlays, cores.
 *
 * Create-with-AI is told to emit every logo as its own `Logo_N` mesh, so the
 * names that find the arms never cover what is printed on them. Left on the
 * front, those parts stay put while the arm swings out from under them.
 *
 * Out at one side and wholly behind the hinge line -- nothing on the frame front
 * is both. Tested against the named arms' own hinge line, so a rivet or corner
 * inset on the front, which ends ahead of it, stays where it is.
 */
export function selectMountedParts(candidates, named, bounds) {
  let hingeZ = -Infinity
  for (const arm of named) if (arm.zFront > hingeZ) hingeZ = arm.zFront
  return candidates.filter((c) =>
    !named.includes(c) &&
    c.minAbsX > bounds.halfWidth * ARM_LATERAL_MIN_RATIO &&
    // One mesh holding both sides' logos cannot ride on either arm.
    c.minX * c.maxX > 0 &&
    c.zFront <= hingeZ)
}

/** How many of a badge's corners are asked what they lie on. */
const BADGE_SAMPLES = 9

/**
 * How clear of the arm a badge must be to belong to the front: this fraction of
 * the frame's half-width (~1.5 mm), and this many times its distance to the front.
 *
 * Measured on 298 live models: a badge lies 0.3 mm off whatever it is printed
 * on, and the ones that belong to a side piece were all 4.3 mm or more from the
 * arm. Anything in between is hinge hardware touching both, and rides as before.
 */
const BADGE_CLEAR_RATIO = 0.02
const BADGE_CLEAR_FACTOR = 4

/**
 * True when a part found beside the arm is really printed on the FRONT: a badge
 * on a leather side piece, which reaches back past the hinge next to the arm.
 * Swung out with the arm it left the leather and hung in the air.
 *
 * Settled by whether most of it is clear of the arm. Models whose front ends ahead of
 * the badge, nearly all of them, skip the search.
 */
function sitsOnFront(part, arms, fronts, bounds) {
  const near = fronts.filter((c) => c.zBack < part.zFront)
  if (!near.length || !part.points) return false
  const armTriangles = arms.flatMap(trianglesOf)
  const frontTriangles = near.flatMap(trianglesOf)
  let onFront = 0
  for (let k = 0; k < BADGE_SAMPLES; k += 1) {
    const p = part.points[Math.floor((k * (part.points.length - 1)) / (BADGE_SAMPLES - 1))]
    const toArm = distanceTo(armTriangles, p)
    if (toArm < bounds.halfWidth * BADGE_CLEAR_RATIO) continue
    if (distanceTo(frontTriangles, p) * BADGE_CLEAR_FACTOR < toArm) onFront += 1
  }
  return onFront > BADGE_SAMPLES / 2
}

/** Distance from a point to the nearest of a list of triangles. */
function distanceTo(triangles, p) {
  const triangle = new THREE.Triangle()
  const closest = new THREE.Vector3()
  let best = Infinity
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2]
    // Most triangles are ruled out by depth or height alone.
    if (Math.min(a.z, b.z, c.z) - p.z > best || p.z - Math.max(a.z, b.z, c.z) > best) continue
    if (Math.min(a.y, b.y, c.y) - p.y > best || p.y - Math.max(a.y, b.y, c.y) > best) continue
    triangle.set(a, b, c).closestPointToPoint(p, closest)
    // A triangle with no area can answer NaN, which must not become the best.
    const distance = closest.distanceTo(p)
    if (distance < best) best = distance
  }
  return best
}

/**
 * How far outside the occluder SHELL WALL the arm is placed, in world units
 * (~14.8 mm).
 *
 * Absolute, not a fraction of the head. A ratio makes the gap scale with head
 * size, which is wrong on its face -- a temple grazes a large head by the same
 * few millimetres as a small one -- and it amplifies any error in the width
 * measurement. At 16% the same face got an 11.6 mm gap under one frame and
 * 15.1 mm under another, and the wider one visibly splayed.
 *
 * Measured from the SHELL, not the skin, because the shell is what culls the
 * arm. An earlier version subtracted the shell's own lateral inflation to aim
 * at the skin instead -- geometrically the "true" gap, but operationally
 * backwards: an arm placed at the skin sits INSIDE the shell, and the shell
 * eats it. Driving the splay by hand at one pinned pose (Willow, yaw -39 deg)
 * and reading the occlusion probe showed exactly that:
 *
 *   splay   earGapRatio   occluderAteWorld   hiddenPct
 *    5.1        +0.122         0.034            41%     <- aimed at the skin
 *    8          +0.094         0.029            38%
 *   11          +0.051         0.021            33%
 *   14          -0.030         0.006            27%
 *   17          -0.064         0.000            22%
 *   20          -0.065         0.000            22%
 *
 * +0.05 is the fail threshold for "stops short of the ear" on earGapRatio, so
 * the skin-aimed version badly failed it while also having the shell eat 41%
 * of the temple. This constant is measured straight off the shell instead, and
 * the caller no longer subtracts any inflation term.
 *
 * WHY IT IS NOW 0.008, NOT 0.0148. That table predates drawing the near arm
 * ON TOP of the occluder in front of the ear (applyNearArmClip), which is what
 * reaching the ear on a turn now depends on -- the shell no longer gets a say
 * there. Re-measured on the three Create-with-AI models with ?probe=1&mock=turn,
 * the turn verdict does not move with this constant at all: 15/15 judged poses,
 * zero arm holes and earGapRatio -0.05..-0.07 at both 0.0148 and 0.004.
 *
 * What it DOES move is the head-on look. 0.0148 is aimed at the joint, behind
 * the ear, so at the ear plane it left the arm's inner edge 3-6 mm outside the
 * shell and the arm 11-32 px past the face outline from the front: the arms
 * visibly flared away from the head. Pose gate ?templegap=1, frontal medians:
 *
 *   clearance   splay    arm off shell at ear   past face outline
 *   0.0148      17.8     +4.2 mm                13-14 px     (aviator, probe bust)
 *   0.008       14.1     +0.2 mm                 5-6 px
 *   0.004       11.9     -2.1 mm (into the head)  2-5 px
 *
 * 0.008 is the value that lands the arm ON the head at the ear: across all
 * three models and four reels it reads -1..+2.3 mm off the shell, where 0.0148
 * read +3..+6.4. Any tighter and the arm runs into the skull there.
 * Tunable with ?templeclear.
 */
export const TEMPLE_SHELL_CLEARANCE = 0.008

/** ?templeclear=<world units, 0..0.05>: override TEMPLE_SHELL_CLEARANCE for tuning. */
export function resolveTempleClearance(search) {
  const raw = parseFloat(new URLSearchParams(search ?? '').get('templeclear'))
  return Number.isFinite(raw) && raw >= 0 && raw <= 0.05 ? raw : TEMPLE_SHELL_CLEARANCE
}


/**
 * Ceiling on the opening, radians (~34 deg).
 *
 * A guard on a bad head measurement, not a target. The solve asks for 24.65
 * degrees at the widest frame-to-head ratio in the current merchant band, so
 * this sits clear of the working range (the AI models solve 5-16 deg).
 */
export const MAX_SPLAY_RAD = 0.6

/**
 * How far the rear segment curls back IN from the front segment, radians (~22).
 *
 * A fixed relative angle, and two attempts at making it per-model were both
 * refuted by measurement rather than abandoned on taste:
 *
 *   aim the rear segment at a fixed absolute lean, subtracting each model's
 *   own authored hook -- predicts WILLOW (hook 25.2 deg) needs LESS curl than
 *   GRIPZ (16.5). Measured, Willow needs MORE. Applied, it gave Willow 2.8
 *   degrees of curl and 0/16 judged poses, end -0.48..-0.39.
 *
 *   target the tip's inward DISPLACEMENT instead, length x sin(angle) -- but
 *   the two rear segments are 65.3 mm and 66.0 mm long, so that predicts the
 *   same angle for both, which is what a fixed curl already does.
 *
 * So the per-model spread is driven by something neither the rear segment's
 * direction nor its length explains, and a third guess fitted to three models
 * would be worth less than the honest constant. See occlusionProbe for where
 * Willow's remaining margin came from instead.
 */
export const TEMPLE_CURL_RAD = 0.384

/**
 * Ceiling on the curl, radians (~40 deg).
 *
 * A guard, not a target: the alternative to clamping a bad angle is a rear
 * segment folded through the skull.
 */
export const MAX_CURL_RAD = 0.7

export const TEMPLE_CUT_RATIO = 0.66

/** Slices along the arm that findHook looks at. */
const HOOK_SLICES = 48

/** Clear space between an arm and the hook under it, as a fraction of the arm's length. */
const HOOK_GAP_RATIO = 0.05

/**
 * How far back along the arm a hook's tip must start. A second bar that begins
 * nearer the hinge than this is part of the arm, not a hook coming back.
 */
const HOOK_MIN_START_RATIO = 0.3

/**
 * Finds the part of an ear hook that has turned round and runs FORWARD again
 * under its own arm, as the wire on a cable temple does.
 *
 * On a face that stretch is behind the ear. The ear cut is a flat plane, though,
 * and the hook comes back through it, so its tip was lifted with the arm and
 * drawn on the cheek with nothing joining the two.
 *
 * Seen in slices across the arm: where a slice holds the arm, then clear space,
 * then something below, the lower thing is the hook.
 *
 * @param {THREE.Vector3[]} triangles the arm's corners, three per triangle
 * @param {number} hingeZ
 * @param {number} zBack
 * @returns {((y:number, z:number) => boolean)|null} whether a point is on the hook
 */
export function findHook(triangles, hingeZ, zBack) {
  const length = hingeZ - zBack
  if (!triangles.length || !(length > 0)) return null
  const step = length / HOOK_SLICES
  const sliceAt = (z) => Math.min(HOOK_SLICES - 1, Math.max(0, Math.floor((hingeZ - z) / step)))
  const slices = Array.from({ length: HOOK_SLICES }, () => [])

  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const corners = [triangles[i], triangles[i + 1], triangles[i + 2]]
    const from = sliceAt(Math.max(corners[0].z, corners[1].z, corners[2].z))
    const to = sliceAt(Math.min(corners[0].z, corners[1].z, corners[2].z))
    for (let s = from; s <= to; s += 1) {
      const front = hingeZ - s * step
      const range = heightWithin(corners, front - step, front)
      if (range) slices[s].push(range)
    }
  }

  const floors = slices.map((ranges) => widestGap(ranges, length * HOOK_GAP_RATIO))
  const start = floors.findIndex((floor) => floor !== null)
  if (start < HOOK_SLICES * HOOK_MIN_START_RATIO) return null
  return (y, z) => {
    const floor = floors[sliceAt(z)]
    return floor !== null && y < floor
  }
}

/** Lowest and highest point of a triangle between two depths, or null if it misses them. */
function heightWithin(corners, zMin, zMax) {
  let low = Infinity, high = -Infinity
  const add = (y) => {
    if (y < low) low = y
    if (y > high) high = y
  }
  for (let k = 0; k < 3; k += 1) {
    const a = corners[k], b = corners[(k + 1) % 3]
    if (a.z >= zMin && a.z <= zMax) add(a.y)
    for (const z of [zMin, zMax]) {
      if ((a.z - z) * (b.z - z) < 0) add(a.y + (b.y - a.y) * ((z - a.z) / (b.z - a.z)))
    }
  }
  return low <= high ? [low, high] : null
}

/** Middle of the widest clear space between height ranges, or null if none is wider than `min`. */
function widestGap(ranges, min) {
  ranges.sort((a, b) => a[0] - b[0])
  let top = -Infinity, widest = min, middle = null
  for (const [low, high] of ranges) {
    if (low - top > widest && top > -Infinity) {
      widest = low - top
      middle = (low + top) / 2
    }
    if (high > top) top = high
  }
  return middle
}

/**
 * Reparents each arm under a pivot at its own hinge so it can be rotated rigidly.
 *
 * `attach` rather than `add`: it preserves each mesh's world transform, so
 * grouping changes nothing until an angle is applied.
 *
 * @returns {Array<{side:number, group:THREE.Group, meshes:Array, hooks:Array}>} one entry per arm
 */
export function buildHinges(glassesRoot) {
  if (!glassesRoot?.traverse) return []
  glassesRoot.updateMatrixWorld?.(true)

  const toRoot = new THREE.Matrix4().copy(glassesRoot.matrixWorld).invert()
  const candidates = []
  const bounds = { minZ: Infinity, maxZ: -Infinity, halfWidth: 0 }

  glassesRoot.traverse((object) => {
    if (!object.isMesh || !object.geometry?.attributes?.position) return
    const c = measurePart(object, toRoot)
    if (c.zBack < bounds.minZ) bounds.minZ = c.zBack
    if (c.zFront > bounds.maxZ) bounds.maxZ = c.zFront
    bounds.halfWidth = Math.max(bounds.halfWidth, c.maxX, -c.minX)
    candidates.push(c)
  })

  if (!candidates.length) return []

  // Trust the names only when they actually produced an ARM. A model that names
  // its hinge pins but calls the arms "Branche" would otherwise hand this two
  // specks at the front and no arms at all.
  const named = candidates.filter((c) => c.named)
  const geometric = selectArms(candidates, bounds)
  const mounted = selectMountedParts(candidates, named, bounds)
  const fronts = candidates.filter((c) => !c.named && !mounted.includes(c))
  const picked = named.some((c) => geometric.includes(c) || isStrap(c, bounds))
    ? named.concat(mounted.filter((c) => !sitsOnFront(c, named, fronts, bounds)))
    : geometric
  if (!picked.length) return []

  // Both arms in one mesh hang from both hinges, so they have to come apart.
  // Given whole to one side, the other arm swung about the wrong hinge.
  const arms = picked.flatMap((c) =>
    c.minX * c.maxX < 0 && c.minAbsX > bounds.halfWidth * ARM_LATERAL_MIN_RATIO ? splitSides(c, toRoot) : [c])

  const hinges = []
  for (const side of [-1, 1]) {
    let mine = arms.filter((c) => Math.sign(c.meanX) === side)
    if (!mine.length) continue

    // The hinge is the frontmost point of the arm cluster.
    let hingeZ = -Infinity
    for (const c of mine) if (c.zFront > hingeZ) hingeZ = c.zFront
    let hx = 0, hy = 0, n = 0
    for (const c of mine) {
      for (const p of c.points) {
        if (p.z < hingeZ - 0.002) continue
        hx += p.x; hy += p.y; n += 1
      }
    }
    if (!n) continue

    const group = new THREE.Group()
    group.name = `templeHinge${side < 0 ? 'Left' : 'Right'}`
    group.position.set(hx / n, hy / n, hingeZ)
    glassesRoot.add(group)
    for (const c of mine) group.attach(c.mesh)

    // Second pivot, at the ear end of the arm. Everything behind the cut is
    // reparented under it so it can curl back in independently -- see
    // TEMPLE_CURL_RAD for why one pivot is not enough.
    let zBack = Infinity
    for (const c of mine) if (c.zBack < zBack) zBack = c.zBack
    const cutZ = hingeZ - (hingeZ - zBack) * TEMPLE_CUT_RATIO
    // `cutZ` is in the ROOT's space; the pivots and the cut itself work in the
    // group's, whose origin is the hinge. Mixing the two cut every arm a hinge
    // depth (2-9 mm) behind its joint, where nothing downstream could find it.
    const cutLocalZ = cutZ - hingeZ

    // Taken off before the cut, so that everything measured there is the arm.
    const hooks = []
    const onHook = findHook(mine.flatMap(trianglesOf), hingeZ, zBack)
    if (onHook) {
      mine = mine.filter((c) => {
        const { hook, rest } = splitHook(c.mesh, toRoot, onHook)
        if (hook) hooks.push(hook)
        c.mesh = rest
        return Boolean(rest)
      })
    }

    const frontMeshes = []
    const rearMeshes = []
    for (const c of mine) {
      const { front, rear } = splitArm(c.mesh, group, cutLocalZ)
      if (front) frontMeshes.push(front)
      if (rear) rearMeshes.push(rear)
    }

    // splitArm added fresh meshes, whose world matrices are not computed until
    // asked for. Measuring the cut before this update silently found no vertices
    // on the plane at all and fell back to the group axis -- the exact placement
    // the joint is meant to avoid.
    glassesRoot.updateMatrixWorld(true)

    // The pivot goes ON the arm, at the centre of the cut face. Putting it on
    // the group's own axis instead is off to one side of a tapering temple, and
    // rotating about an axis beside the arm translates it as well as turning it.
    const joint = cutCentre(rearMeshes, group, cutLocalZ)
    const curl = new THREE.Group()
    curl.name = `templeCurl${side < 0 ? 'Left' : 'Right'}`
    group.add(curl)
    curl.position.set(joint.x, joint.y, cutLocalZ)
    for (const mesh of [...rearMeshes, ...hooks]) curl.attach(mesh)

    hinges.push({
      side,
      group,
      curl,
      meshes: [...frontMeshes, ...rearMeshes],
      // Never lifted over the face, so kept out of `meshes`; see findHook.
      hooks,
      frontMeshes,
      rearMeshes,
      hingeLocal: { x: hx / n, y: hy / n, z: hingeZ },
      cutZ,
      // Where the arm actually SITS at the joint, and how far back that is. The
      // splay is solved from these rather than fixed, so it adapts to both the
      // frame and the head -- see solveSplay.
      armLateral: armLateralAt(rearMeshes.concat(frontMeshes), glassesRoot, cutZ) ?? Math.abs(hx / n),
      jointDepth: Math.abs(cutZ),
      // The lean the rear segment ALREADY has, as the model was authored. This
      // is what lets one target angle suit every frame: a temple that already
      // hooks hard inward needs little curl added, one that runs straight back
      // needs a lot, and a fixed curl gave the two extremes opposite errors.
      rearAngle: rearLean(rearMeshes, group, curl, side),
      baseX: group.position.x,
    })
  }

  return hinges
}

/** Where one part sits, in the frame's own space. */
function measurePart(mesh, toRoot) {
  const attribute = mesh.geometry.attributes.position
  const local = new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld)
  let zFront = -Infinity, zBack = Infinity, minAbsX = Infinity, sumX = 0
  let minX = Infinity, maxX = -Infinity
  const points = []
  for (let i = 0; i < attribute.count; i += 1) {
    const p = new THREE.Vector3().fromBufferAttribute(attribute, i).applyMatrix4(local)
    if (p.z > zFront) zFront = p.z
    if (p.z < zBack) zBack = p.z
    if (Math.abs(p.x) < minAbsX) minAbsX = Math.abs(p.x)
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    sumX += p.x
    points.push(p)
  }
  return {
    mesh, points, zFront, zBack, minAbsX, minX, maxX,
    meanX: sumX / attribute.count,
    named: isTempleMesh(mesh),
  }
}

/** A part's corners, three per triangle, whether or not its mesh is indexed. */
function trianglesOf({ mesh, points }) {
  const index = mesh.geometry.index
  return index ? Array.from(index.array, (i) => points[i]) : points
}

/** One piece of a mesh, standing exactly where the whole one stood. */
function pieceOf(mesh, geometry, suffix) {
  const part = new THREE.Mesh(geometry, mesh.material)
  part.name = `${mesh.name}__${suffix}`
  part.userData.isLens = mesh.userData.isLens
  part.applyMatrix4(mesh.matrix)
  part.castShadow = mesh.castShadow
  part.receiveShadow = mesh.receiveShadow
  part.renderOrder = mesh.renderOrder
  mesh.parent.add(part)
  part.updateMatrixWorld(true)
  return part
}

/** Replaces a mesh holding both arms with one mesh per side. */
function splitSides(c, toRoot) {
  const e = new THREE.Matrix4().multiplyMatrices(toRoot, c.mesh.matrixWorld).elements
  const { yes, no } = splitTriangles(c.mesh.geometry, (x, y, z) => e[0] * x + e[4] * y + e[8] * z + e[12] < 0)
  const sides = [pieceOf(c.mesh, yes, 'left'), pieceOf(c.mesh, no, 'right')]
  c.mesh.parent.remove(c.mesh)
  return sides.map((mesh) => measurePart(mesh, toRoot))
}

/** Takes the hook off one arm mesh; either half is null when there is nothing in it. */
function splitHook(mesh, toRoot, onHook) {
  const local = new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld)
  const p = new THREE.Vector3()
  const { yes, no } = splitTriangles(mesh.geometry, (x, y, z) => {
    p.set(x, y, z).applyMatrix4(local)
    return onHook(p.y, p.z)
  })
  if (!yes.attributes.position.count) return { hook: null, rest: mesh }
  if (!no.attributes.position.count) return { hook: mesh, rest: null }
  const made = { hook: pieceOf(mesh, yes, 'hook'), rest: pieceOf(mesh, no, 'arm') }
  mesh.parent.remove(mesh)
  return made
}

/**
 * How close to the cut plane a vertex must sit to count as ON it, metres.
 *
 * The cut vertices are exact in the geometry, but they are read back through a
 * local -> world -> group round trip in float32, so an exact comparison finds
 * nothing.
 */
const CUT_PLANE_EPSILON_M = 1e-4

/** Half-thickness of the slice averaged to locate the arm at the joint. */
const JOINT_SLICE_M = 0.004

/**
 * Mean |lateral| of the arm where the joint cuts it, in the frame's own space.
 *
 * This, not the frame's overall half-width, is where the arm has to reach OUT
 * from. The two are not the same and only one of them is a property of the arm:
 * normalizeModel forces every model to the same 0.145 m front, so GRIPZ and
 * WILLOW both measure 85 mm across and tell you nothing, while their arms sit at
 * 77.2 mm and 75.3 mm -- which is the number the geometry actually turns on.
 *
 * Null when nothing is there to measure (an arm shipped in parts with a gap at
 * the joint). Never 0: that says the arm sits at the centre of the head, and
 * solveSplay answers it by throwing both arms open to MAX_SPLAY_RAD.
 */
function armLateralAt(meshes, glassesRoot, cutZ) {
  const v = new THREE.Vector3()
  let sum = 0, n = 0
  for (const mesh of meshes) {
    const attribute = mesh.geometry?.attributes?.position
    if (!attribute) continue
    for (let i = 0; i < attribute.count; i += 1) {
      v.fromBufferAttribute(attribute, i)
      mesh.localToWorld(v)
      glassesRoot.worldToLocal(v)
      if (Math.abs(v.z - cutZ) > JOINT_SLICE_M) continue
      sum += Math.abs(v.x); n += 1
    }
  }
  return n ? sum / n : null
}

/**
 * Mean x,y of the rear piece's vertices lying on the cut plane.
 *
 * Those vertices are exactly the ones splitAtPlane generated, so this is the
 * centre of the cut face rather than an approximation of it.
 */
function cutCentre(rearMeshes, group, cutLocalZ) {
  const v = new THREE.Vector3()
  let sx = 0, sy = 0, n = 0
  for (const mesh of rearMeshes) {
    const attribute = mesh.geometry?.attributes?.position
    if (!attribute) continue
    for (let i = 0; i < attribute.count; i += 1) {
      v.fromBufferAttribute(attribute, i)
      mesh.localToWorld(v)
      group.worldToLocal(v)
      if (Math.abs(v.z - cutLocalZ) > CUT_PLANE_EPSILON_M) continue
      sx += v.x; sy += v.y; n += 1
    }
  }
  return n ? { x: sx / n, y: sy / n } : { x: 0, y: 0 }
}

/**
 * Inward angle of the rear segment as authored, measured at the joint.
 *
 * Zero means it runs straight back; positive means it already hooks toward the
 * head. Sign is folded per side so both arms report the same way.
 */
function rearLean(rearMeshes, group, curl, side) {
  const v = new THREE.Vector3()
  let tip = null
  for (const mesh of rearMeshes) {
    const attribute = mesh.geometry?.attributes?.position
    if (!attribute) continue
    for (let i = 0; i < attribute.count; i += 1) {
      v.fromBufferAttribute(attribute, i)
      mesh.localToWorld(v)
      curl.worldToLocal(v)
      if (!tip || v.z < tip.z) tip = v.clone()
    }
  }
  if (!tip || !(tip.z < 0)) return 0
  return Math.atan2(-side * tip.x, -tip.z)
}

/**
 * Cuts one arm mesh at `cutLocalZ` (in the hinge GROUP's space, so measured from
 * the hinge) and leaves the two halves in the scene in its place.
 *
 * When the cut lands off the end of this mesh it stays whole, which is normal:
 * an arm is often several parts. A hinge screw ahead of the cut comes back as
 * `front`, a tip inlay behind it as `rear`, and the other side is null.
 *
 * @returns {{front: THREE.Mesh|null, rear: THREE.Mesh|null}}
 */
function splitArm(mesh, group, cutLocalZ) {
  const geometry = mesh.geometry

  // The cut is a plane of constant z in the GROUP's space; express it as a
  // signed distance over the mesh's own vertices so the split needs no transform.
  const toGroup = new THREE.Matrix4().copy(group.matrixWorld).invert().multiply(mesh.matrixWorld)
  const e = toGroup.elements
  const distance = (x, y, z) => (e[2] * x + e[6] * y + e[10] * z + e[14]) - cutLocalZ

  const position = geometry.attributes.position
  let front = false, rear = false
  for (let i = 0; i < position.count && !(front && rear); i += 1) {
    if (distance(position.getX(i), position.getY(i), position.getZ(i)) >= 0) front = true
    else rear = true
  }
  if (!rear) return { front: mesh, rear: null }
  if (!front) return { front: null, rear: mesh }

  const pieces = splitAtPlane(geometry, distance)
  const made = { front: pieceOf(mesh, pieces.front, 'front'), rear: pieceOf(mesh, pieces.rear, 'rear') }
  mesh.parent.remove(mesh)
  return made
}



/**
 * The opening angle each arm needs, solved from the head it is being worn on.
 *
 * A fixed angle cannot be right, and the cost of pretending otherwise is not
 * subtle. Scaling the frame is equivalent to changing the head's width relative
 * to it, and swept that way on GRIPZ the required angle moves from 12 to 28
 * degrees over a 25% range -- while the angle that suits this mock head, 20,
 * leaves a NARROWER head with 43.6 px of temple hanging past the silhouette and
 * 0/8 judged poses, the tip sailing clear of the ear. Real head breadth averages
 * 145-155 mm and this fixture is 162, so that broken case is the common one.
 *
 * What has to happen is a REACH: the arm starts at `armLateral` and must arrive
 * at the head's half-width plus a grazing margin, and the angle is whatever
 * delivers that at the joint. Validated by predicting before measuring, under
 * the formula in place at the time (headHalf x 1.16, since superseded by the
 * ray-cast head-width measurement) --
 *
 *   frame scale     0.90    1.00    1.12
 *   predicted       28.6    20.0    14.5 deg   <- headHalf x 1.16 (superseded)
 *   measured        28      18-20   12-16
 *   (at 0.90, 24 scores 2/7 and 28 scores 8/8; at 1.12, 20 scores 0/8)
 *
 * This table is historical evidence for that superseded formula, not a current
 * prediction: under the ray-cast headHalf with the old 0.0148 clearance the
 * same three frame-scale cases solved to 19.3 / 13.6 / 8.3 deg (less now --
 * see TEMPLE_SHELL_CLEARANCE).
 *
 * @param {number} headHalf measured head half-width, world units
 * @param {number} armLateral where the arm sits at the joint, world units
 * @param {number} jointDepth how far back the joint is, world units
 * @returns {number} radians
 */
export function solveSplay(headHalf, armLateral, jointDepth, clearance = TEMPLE_SHELL_CLEARANCE) {
  if (!(jointDepth > 0) || !(headHalf > 0) || !Number.isFinite(armLateral)) return 0
  const reach = headHalf + clearance - armLateral
  // Clamped at zero, not allowed to go negative: a frame already wider than the
  // head asks for a negative reach, and honouring it would rotate the arm
  // inward until it clamped through the cheek.
  const sine = Math.min(Math.max(reach / jointDepth, 0), 1)
  return Math.min(Math.asin(sine), MAX_SPLAY_RAD)
}

/**
 * Sets the rear segment's inward angle, relative to the front segment.
 *
 * Clamped, so a bad angle cannot fold an arm through the head.
 */
export function applyCurl(hinges, angle) {
  for (const hinge of hinges) {
    if (!hinge.curl) continue
    hinge.curl.rotation.y = hinge.side * Math.min(Math.max(angle, 0), MAX_CURL_RAD)
  }
}

/** Sets each arm's opening angle. Sign is per side so both swing outward. */
export function applySplay(hinges, angle) {
  for (const hinge of hinges) {
    hinge.group.rotation.y = -hinge.side * angle
  }
}

/**
 * Sets each arm's outward shift, in the frame's own local units.
 *
 * Rebuilt from the pivot's original position every time, so repeated solves
 * cannot accumulate.
 */
export function applyOffset(hinges, offsetLocal) {
  for (const hinge of hinges) {
    hinge.group.position.x = hinge.baseX + hinge.side * offsetLocal
  }
}

/**
 * Render order for the near arm, which must be BEFORE the occluder's -1.
 *
 * The occluder is colorWrite:false, so it can only write depth -- anything drawn
 * before it keeps its pixels. That is the whole mechanism.
 */
export const TEMPLE_ON_TOP_ORDER = -2

/**
 * Added for the see-through parts of an arm, so they draw after its solid ones
 * and a wire core shows inside its crystal shell. Less than one whole step, or
 * the lifted shell would land on the occluder's own number.
 */
export const SEE_THROUGH_ORDER_STEP = 0.5

/**
 * Draws the arm nearest the camera in front of the occluder, cut at the ear.
 *
 * A real temple is NEVER hidden by the face in front of the ear -- it lies
 * outside the skin the whole way -- and is ALWAYS hidden behind it. The occluder
 * cannot express that: it is one closed surface, so it hides the arm wherever
 * the arm passes inside it, which on a frame whose temples are narrower than the
 * head is most of the run. The measured consequence was a hard choice between an
 * arm eaten from mid-cheek back and an arm standing 21 px proud of the ear, and
 * no combination of splay, curl, joint position, shell bulge or frame scale
 * escaped it.
 *
 * So the rule is applied directly instead: the near arm is drawn before the
 * occluder and clipped at the ear plane. In front of the ear it is always
 * visible, behind it nothing is drawn at all -- which is the same thing the
 * occluder was there to achieve for that stretch.
 *
 * Only the NEAR arm. Applied to both, the far arm shows through the head: 651 of
 * its 1529 pixels drew straight through the skull. Restricted to the near one,
 * the far arm's occlusion is bit-for-bit what it was (614/1480 either way).
 *
 * @param {Array} hinges
 * @param {number} nearSide -1, 1, or 0 for "too frontal to say"
 * @param {THREE.Plane|null} earPlane world-space, normal pointing out of the face
 * @param {THREE.Plane|null} behindPlane the same cut, facing back
 * @param {THREE.Plane|null} [endPlane] where the behind-ear stretch stops
 *   (TEMPLE_BEHIND_EAR_KEEP_M behind the cut), facing forward
 */
export function applyNearArmClip(hinges, nearSide, earPlane, behindPlane, endPlane = null) {
  const behindEar = endPlane ? [behindPlane, endPlane] : [behindPlane]
  for (const hinge of hinges) {
    const near = nearSide !== 0 && hinge.side === nearSide && earPlane
    for (const mesh of hinge.meshes) {
      ownMaterial(mesh)
      const step = isSeeThroughArm(mesh.material) ? SEE_THROUGH_ORDER_STEP : 0
      mesh.renderOrder = (near ? TEMPLE_ON_TOP_ORDER : 0) + step
      setClip(mesh.material, near ? [earPlane] : null)

      // The stretch BEHIND the ear plane, drawn normally so the head and ear
      // hide it. Discarding it instead leaves the cut edge showing wherever the
      // ear does not happen to cover it -- at +/-25 degrees of pitch the arm
      // ended in mid-air with a hard diagonal edge on the cheek.
      const behind = nearArmRemainder(mesh)
      behind.visible = Boolean(near && behindPlane)
      behind.renderOrder = step
      // Cleared, not just hidden. A plane left on an invisible piece is the
      // LAST head pose's, so the first frame that makes the piece visible again
      // without re-clipping draws it cut at where the ear used to be.
      // The END plane stops it short of the curled tip: the occluder is the
      // skull with no outer ear, so the tip hanging down behind the ear was
      // hidden by nothing and drew across the earlobe.
      setClip(behind.material, behind.visible ? behindEar : null)
    }
    // Never lifted. On the near arm it is kept to the same stretch behind the
    // ear as the rest of the arm; elsewhere the head hides it as it always did.
    for (const hook of hinge.hooks ?? []) {
      ownMaterial(hook)
      hook.renderOrder = isSeeThroughArm(hook.material) ? SEE_THROUGH_ORDER_STEP : 0
      setClip(hook.material, near && behindPlane ? behindEar : null)
    }
  }
}

/**
 * Gives an arm mesh its own material, once: the merchant's may be shared with
 * the frame front, and clipping it there would cut the lenses in half.
 */
function ownMaterial(mesh) {
  if (mesh.userData.templeClipMaterial) return
  mesh.material = cloneArmMaterial(mesh.material)
  mesh.userData.templeClipMaterial = true
}

/** Adds or removes clipping planes, recompiling only when the count changes. */
function setClip(material, planes) {
  const before = material.clippingPlanes
  if ((before ? before.length : 0) !== (planes ? planes.length : 0)) {
    material.needsUpdate = true
  }
  material.clippingPlanes = planes
}

/**
 * The sibling that draws the part of an arm behind the ear plane.
 *
 * Shares the geometry -- only the material and the clipping differ -- so this
 * costs a draw call on one arm, not a copy of the mesh.
 */
function nearArmRemainder(mesh) {
  if (mesh.userData.templeBehind) return mesh.userData.templeBehind
  const behind = new THREE.Mesh(mesh.geometry, cloneArmMaterial(mesh.material))
  behind.name = `${mesh.name}__behind`
  behind.castShadow = mesh.castShadow
  behind.receiveShadow = mesh.receiveShadow
  behind.position.copy(mesh.position)
  behind.quaternion.copy(mesh.quaternion)
  behind.scale.copy(mesh.scale)
  mesh.parent?.add(behind)
  mesh.userData.templeBehind = behind
  return behind
}

/**
 * Below this yaw neither arm is meaningfully nearer, and the temples are hidden
 * behind the frame and the head anyway. Flipping sides here would only pop.
 */
export const NEAR_ARM_YAW_DEG = 8

/**
 * Once lifted, the near arm stays lifted until the head is back inside this.
 * One threshold made a turn that peaked near 8 degrees lift the arm for a
 * single frame (-8.2 then -7.8 on real-turn-kling), a visible pop.
 */
export const NEAR_ARM_RELEASE_DEG = 5

/**
 * Which arm is nearer the camera (-1, 1, or 0 for neither), with hysteresis.
 * @param {number} yawDeg displayed head yaw
 * @param {number} prevSide the previous frame's answer
 */
export function nearArmSide(yawDeg, prevSide = 0) {
  const side = yawDeg >= 0 ? -1 : 1
  const limit = prevSide === side ? NEAR_ARM_RELEASE_DEG : NEAR_ARM_YAW_DEG
  return Math.abs(yawDeg) < limit ? 0 : side
}

/**
 * How far BEHIND the tragion the near arm is cut, metres.
 *
 * The tragion is the front of the ear, so cutting exactly there leaves the cut
 * edge on the skin rather than tucked behind anything -- at +/-25 degrees of
 * pitch the arm visibly ended in mid-air with a hard diagonal edge, about 40 px
 * short of where the ear actually looked. Moving the cut back puts it inside the
 * ear's own outline, where the ear covers it.
 */
export const TEMPLE_CUT_BEHIND_EAR_M = 0.012

/**
 * How much of the near arm is kept BEHIND the cut, metres.
 *
 * Enough for the arm to run on into the head instead of ending at the cut (the
 * cut edge shows at +/-25 degrees of pitch otherwise), short of the curled tip.
 * The occluder has no outer ear, so the tip, which hangs down behind the ear,
 * is hidden by nothing and drew as a dark sliver across the earlobe.
 */
export const TEMPLE_BEHIND_EAR_KEEP_M = 0.01
