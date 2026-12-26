import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  LENS_MASK_LAYER, LensSeeThrough, SEE_THROUGH_FAR_M, SEE_THROUGH_NEAR_M, applySeeThrough, lensBackZ, resolveSeeThrough,
} from '../../src/core/lensSeeThrough.js'

// A frame as GLBs arrive: a lens under a scaled, turned node, and an arm.
function glasses() {
  const root = new THREE.Group()
  const node = new THREE.Group()
  node.scale.setScalar(0.01)
  node.rotation.y = Math.PI
  const lensMaterial = new THREE.MeshPhysicalMaterial({ transparent: true, opacity: 0.4 })
  lensMaterial.name = 'Lens'
  const lens = new THREE.Mesh(new THREE.BoxGeometry(5, 4, 0.2), lensMaterial)
  lens.position.set(-3, 0, -6) // z +0.06 in the glasses' space
  node.add(lens)
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.01, 0.14), new THREE.MeshStandardMaterial())
  arm.position.set(0.07, 0, -0.01)
  root.add(node, arm)
  return { root, lens, arm }
}

function fakeRenderer(onRender = () => {}) {
  let target = null
  let alpha = 0.25
  const color = new THREE.Color(0x123456)
  return {
    render: vi.fn((scene, camera) => onRender({ target, scene, camera })),
    getDrawingBufferSize: (v) => v.set(801, 600),
    getRenderTarget: () => target,
    setRenderTarget: (t) => { target = t },
    getClearAlpha: () => alpha,
    getClearColor: (c) => c.copy(color),
    setClearColor: (c, a) => { color.set(c); alpha = a },
    state: () => ({ target, alpha, color: color.getHex() }),
  }
}

const compile = (material) => {
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <project_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <dithering_fragment>\n}',
  }
  material.onBeforeCompile(shader, null)
  return shader
}

describe('resolveSeeThrough', () => {
  it('defaults, follows ?seethrough= and can be turned off', () => {
    expect(resolveSeeThrough('')).toEqual({ near: SEE_THROUGH_NEAR_M, far: SEE_THROUGH_FAR_M })
    expect(resolveSeeThrough('?seethrough=100').far).toBeCloseTo(0.1)
    expect(resolveSeeThrough('?seethrough=100').near).toBeCloseTo(0.03)
    expect(resolveSeeThrough('?seethrough=0')).toBeNull()
    expect(resolveSeeThrough('?seethrough=-5').far).toBe(SEE_THROUGH_FAR_M)
  })

  it('leaves the rim and nose pads alone and is gone well before the ear', () => {
    expect(SEE_THROUGH_NEAR_M).toBeGreaterThanOrEqual(0.015)
    expect(SEE_THROUGH_FAR_M).toBeLessThanOrEqual(0.06)
  })
})

describe('lensBackZ', () => {
  it('reads the back of the lens in the glasses\' own space, whatever the node scale, turn or pose', () => {
    const { root, lens } = glasses()
    expect(lensBackZ(root, [lens])).toBeCloseTo(0.059)
    root.position.set(1, 2, -3)
    root.rotation.set(0.2, 0.7, 0)
    root.scale.setScalar(1.2)
    expect(lensBackZ(root, [lens])).toBeCloseTo(0.059)
  })
})

describe('applySeeThrough', () => {
  it('fades premultiplied when opaque and by alpha when transparent', () => {
    const material = new THREE.MeshStandardMaterial()
    applySeeThrough(material, { uLensMask: { value: null } })
    const { fragmentShader, uniforms } = compile(material)
    expect(fragmentShader).toMatch(/#if defined\(OPAQUE\) \|\| defined\(PREMULTIPLIED_ARM\)\s+gl_FragColor \*= seen;\s+#else\s+gl_FragColor\.a \*= seen;/)
    expect(uniforms).toHaveProperty('uLensMask')
  })

  it('keeps an earlier shader hook and its cache key', () => {
    const material = new THREE.MeshStandardMaterial()
    const earlier = vi.fn()
    material.onBeforeCompile = earlier
    material.customProgramCacheKey = () => 'earlier'
    applySeeThrough(material, {})
    compile(material)
    expect(earlier).toHaveBeenCalledTimes(1)
    expect(material.customProgramCacheKey()).toBe('earlier|seeThrough')
  })
})

describe('LensSeeThrough', () => {
  const start = (range = resolveSeeThrough('')) => {
    const model = glasses()
    const scene = new THREE.Scene()
    scene.add(model.root)
    const see = new LensSeeThrough(range)
    see.setGlassesRoot(model.root)
    return { ...model, scene, see, camera: new THREE.PerspectiveCamera() }
  }

  it('measures metres behind the lens along the frame, at any pose', () => {
    const { root, scene, see, camera } = start()
    root.position.set(0.1, -0.2, -0.6)
    root.rotation.set(0.3, -0.8, 0.1)
    see.update(fakeRenderer(), scene, camera)
    const plane = see.uniforms.uLensPlane.value
    for (const behind of [0, 0.03, 0.13]) {
      const world = root.localToWorld(new THREE.Vector3(0.07, 0.01, 0.059 - behind))
      expect(plane.dot(new THREE.Vector4(world.x, world.y, world.z, 1))).toBeCloseTo(behind)
    }
  })

  it('masks only the lenses, at half size, and puts the renderer back', () => {
    const { lens, arm, scene, see, camera } = start()
    let during = null
    const renderer = fakeRenderer(({ target, scene: s, camera: c }) => {
      during = { w: target.width, h: target.height, lens: lens.layers.test(c.layers), arm: arm.layers.test(c.layers), override: Boolean(s.overrideMaterial) }
    })
    const before = renderer.state()
    see.update(renderer, scene, camera)
    expect(during).toEqual({ w: 401, h: 300, lens: true, arm: false, override: true })
    expect(renderer.state()).toEqual(before)
    expect(scene.overrideMaterial).toBeNull()
    expect(camera.layers.mask).toBe(1)
    // The lens itself still draws in the normal pass.
    expect(lens.layers.isEnabled(0)).toBe(true)
    expect(lens.layers.isEnabled(LENS_MASK_LAYER)).toBe(true)
  })

  it('teaches the arms once, never the lens, and again when a material is cloned', () => {
    const { lens, arm, scene, see, camera } = start()
    const renderer = fakeRenderer()
    see.update(renderer, scene, camera)
    see.update(renderer, scene, camera)
    expect(arm.material.customProgramCacheKey().split('seeThrough')).toHaveLength(2)
    expect(lens.material.customProgramCacheKey()).not.toContain('seeThrough')
    // applyNearArmClip clones the arm's material after the glasses arrive, and
    // a clone drops the shader hook.
    arm.material = arm.material.clone()
    see.update(renderer, scene, camera)
    expect(arm.material.customProgramCacheKey()).toContain('seeThrough')
    expect(compile(arm.material).uniforms.uLensMask).toBe(see.uniforms.uLensMask)
  })

  it('costs nothing when off, when hidden, or without a lens', () => {
    for (const setup of [
      () => start(null),
      () => { const s = start(); s.root.visible = false; return s },
      () => { const s = start(); s.lens.material.name = 'Front'; s.see.setGlassesRoot(s.root); return s },
    ]) {
      const { scene, see, camera } = setup()
      const renderer = fakeRenderer()
      see.update(renderer, scene, camera)
      expect(renderer.render).not.toHaveBeenCalled()
    }
  })
})
