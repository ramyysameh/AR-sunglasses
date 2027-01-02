/**
 * How much of a temple arm is seen THROUGH a lens.
 *
 * On a turned head the first stretch of the far arm really is visible through
 * the far lens, between the hinge and the point where the face hides it. The
 * rest is not: the side of the head covers it. The head occluder cannot be
 * trusted with that, because it is built from the FACE oval, and the skull and
 * hair behind it are wider. In that margin nothing hid the arm, and its rear
 * showed through the lens. Measured on the real-face reel with the Olymp
 * (scripts/pose-gate.mjs, ?lensarm=1): up to 132 mm behind the hinge, the tip
 * itself, at only 6 degrees of yaw. Widening the occluder is not the answer: it
 * eats the arm OUTSIDE the lens, in mid-air (see headShell.js).
 *
 * So the frame's own materials fade out behind a lens, by distance back along
 * the frame. A small mask of where the lenses are on screen is drawn first; the
 * frame's shader reads it. Outside the lenses the mask is black and nothing
 * changes, and nothing but the glasses is touched.
 *
 * Tried before this and rejected: a depth-only copy of the lens pushed back
 * behind it. A single plane ended the arm in a hard-edged stub floating in the
 * lens; spreading the plane with noise made visible dots through clear lenses,
 * and either way it also cut the contact shadow on the skin behind the lens.
 */
import * as THREE from 'three'
import { isLensMesh } from './contactShadow.js'

/** Metres behind the lens where the frame starts to fade, and where it is gone. */
export const SEE_THROUGH_NEAR_M = 0.015
export const SEE_THROUGH_FAR_M = 0.05

/** Only the mask pass's camera sees this layer; the filter pass uses 1. */
export const LENS_MASK_LAYER = 2

/** The mask is blurry on purpose: the rim covers its edge. */
const MASK_SCALE = 0.5

/**
 * ?seethrough=<mm> moves the far end (the near end keeps its share of it);
 * 0 shows the whole arm, as before.
 *
 * @param {string} search
 * @returns {{ near: number, far: number } | null} metres
 */
export function resolveSeeThrough(search) {
  const mm = parseFloat(new URLSearchParams(search).get('seethrough'))
  if (mm === 0) return null
  const far = mm > 0 && mm <= 500 ? mm / 1000 : SEE_THROUGH_FAR_M
  return { near: far * (SEE_THROUGH_NEAR_M / SEE_THROUGH_FAR_M), far }
}

/**
 * Where the lenses end at the back, in the glasses' own space (z forward).
 *
 * @param {THREE.Object3D} root
 * @param {THREE.Mesh[]} lenses
 * @returns {number}
 */
export function lensBackZ(root, lenses) {
  root.updateMatrixWorld(true)
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const box = new THREE.Box3()
  const matrix = new THREE.Matrix4()
  for (const lens of lenses) {
    if (!lens.geometry.boundingBox) lens.geometry.computeBoundingBox()
    box.union(lens.geometry.boundingBox.clone().applyMatrix4(matrix.multiplyMatrices(toRoot, lens.matrixWorld)))
  }
  return box.min.z
}

/**
 * Teaches one frame material to fade behind the lenses. Chains any earlier
 * onBeforeCompile / customProgramCacheKey, as applyTempleFade does.
 *
 * @param {THREE.Material} material
 * @param {Record<string, { value: any }>} uniforms shared by every material
 */
export function applySeeThrough(material, uniforms) {
  const previous = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    previous?.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec4 uLensPlane;\nvarying float vBehindLens;\nvarying vec4 vSeeThroughClip;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n  vBehindLens = dot(uLensPlane, modelMatrix * vec4(transformed, 1.0));\n  vSeeThroughClip = gl_Position;',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uLensMask;\nuniform vec2 uSeeThrough;\nvarying float vBehindLens;\nvarying vec4 vSeeThroughClip;')
      .replace(
        '#include <dithering_fragment>',
        `  float behindLens = smoothstep(uSeeThrough.x, uSeeThrough.y, vBehindLens);
  float seen = 1.0 - behindLens * texture2D(uLensMask, vSeeThroughClip.xy / vSeeThroughClip.w * 0.5 + 0.5).r;
  if (seen <= 0.01) discard;
  // An opaque material is drawn without blending straight onto the canvas the
  // page composites over the video, premultiplied, so it carries its own fade.
  // Glass temple arms are blended premultiplied too (cloneArmMaterial).
#if defined(OPAQUE) || defined(PREMULTIPLIED_ARM)
  gl_FragColor *= seen;
#else
  gl_FragColor.a *= seen;
#endif
#include <dithering_fragment>`,
      )
  }
  const previousKey = material.customProgramCacheKey?.bind(material)
  material.customProgramCacheKey = () => `${previousKey ? previousKey() : ''}|seeThrough`
  material.needsUpdate = true
}

export class LensSeeThrough {
  /** @param {{ near: number, far: number } | null} range */
  constructor(range) {
    this.range = range
    this.root = null
    this.lenses = []
    this.backZ = 0
    this.target = null
    // Seen materials, by identity: a clone copies userData but not the shader
    // hook, and the arms' materials are cloned after the glasses arrive
    // (applyNearArmClip), so a flag on the material would lie.
    this._done = new WeakSet()
    this._size = new THREE.Vector2()
    this._toRoot = new THREE.Matrix4()
    this._clear = new THREE.Color()
    this._white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false })
    this.uniforms = {
      uLensMask: { value: null },
      // dot(plane, world position) = metres behind the lenses.
      uLensPlane: { value: new THREE.Vector4() },
      uSeeThrough: { value: new THREE.Vector2(range?.near ?? 0, range?.far ?? 0) },
    }
  }

  setGlassesRoot(root) {
    this.root = root ?? null
    this.lenses = []
    if (!root || !this.range) return
    root.traverse((o) => {
      // A mesh that also carries the frame would mask the frame, not a lens.
      if (o.isMesh && !o.userData.isLensFilter && !Array.isArray(o.material) && isLensMesh(o)) this.lenses.push(o)
    })
    if (this.lenses.length) this.backZ = lensBackZ(root, this.lenses)
  }

  /** Gives materials that have not got it yet the fade. Changes their program. */
  patchMaterials() {
    if (!this.lenses.length) return
    this.root.traverse((o) => {
      if (!o.isMesh || Array.isArray(o.material) || this._done.has(o.material) || isLensMesh(o) || o.userData.isLensFilter) return
      this._done.add(o.material)
      applySeeThrough(o.material, this.uniforms)
    })
  }

  /** Draws the lens mask for this pose. Call before the frame is rendered. */
  update(renderer, scene, camera) {
    if (!this.lenses.length || !this.root?.visible) return
    this.patchMaterials()

    // Metres behind the lenses, along the glasses' own depth axis, as a plane
    // in world space: -(row z of world-to-glasses), offset by the lens back.
    this.root.updateMatrixWorld()
    const e = this._toRoot.copy(this.root.matrixWorld).invert().elements
    this.uniforms.uLensPlane.value.set(-e[2], -e[6], -e[10], this.backZ - e[14])

    renderer.getDrawingBufferSize(this._size).multiplyScalar(MASK_SCALE).ceil()
    this.target ??= new THREE.WebGLRenderTarget(1, 1)
    if (this.target.width !== this._size.x || this.target.height !== this._size.y) {
      this.target.setSize(this._size.x, this._size.y)
    }
    this.uniforms.uLensMask.value = this.target.texture

    for (const lens of this.lenses) lens.layers.enable(LENS_MASK_LAYER)
    const previousTarget = renderer.getRenderTarget()
    const previousOverride = scene.overrideMaterial
    const mask = camera.layers.mask
    const alpha = renderer.getClearAlpha()
    renderer.getClearColor(this._clear)
    renderer.setClearColor(0x000000, 0)
    camera.layers.set(LENS_MASK_LAYER)
    scene.overrideMaterial = this._white
    renderer.setRenderTarget(this.target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(previousTarget)
    scene.overrideMaterial = previousOverride
    camera.layers.mask = mask
    renderer.setClearColor(this._clear, alpha)
  }

  dispose() {
    this.target?.dispose()
    this.target = null
    this._white.dispose()
    this.root = null
    this.lenses = []
  }
}
