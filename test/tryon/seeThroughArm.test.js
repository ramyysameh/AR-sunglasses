import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { WebGLRenderLists } from '../../node_modules/three/src/renderers/webgl/WebGLRenderLists.js'
import { cloneArmMaterial, isSeeThroughArm } from '../../src/models/seeThroughArm.js'
import { applyNearArmClip } from '../../src/models/templeHinge.js'
import { OCCLUDER_RENDER_ORDER } from '../../src/occlusion/FaceOccluder.js'

const EAR = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.1)
const BEHIND = new THREE.Plane(new THREE.Vector3(0, 0, -1), -0.1)

const glass = (options = {}) => new THREE.MeshPhysicalMaterial({ transmission: 0.6, ...options })
const tinted = () => new THREE.MeshPhysicalMaterial({ transparent: true, opacity: 0.4, depthWrite: false })
const solid = () => new THREE.MeshPhysicalMaterial({ color: 0x222222 })

function arm(...materials) {
  const group = new THREE.Group()
  const meshes = materials.map((material, i) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.01, 0.12), material)
    mesh.name = `Temple_L_${i}`
    group.add(mesh)
    return mesh
  })
  return { side: -1, group, meshes }
}

/** The order three.js itself would draw these in: opaque, transmissive, then transparent. */
function drawOrder(objects) {
  const list = new WebGLRenderLists().get(new THREE.Scene(), 0)
  list.init()
  objects.forEach((o, i) => list.push(o, o.geometry, o.material, 0, i, null))
  list.sort()
  return [...list.opaque, ...list.transmissive, ...list.transparent].map((item) => item.object)
}

const head = () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ colorWrite: false }))
  mesh.renderOrder = OCCLUDER_RENDER_ORDER
  return mesh
}

describe('a see-through arm on a turned head', () => {
  it.each([['glass', glass], ['tinted', tinted], ['solid', solid]])('draws a %s near arm before the head', (_, make) => {
    const hinge = arm(make())
    applyNearArmClip([hinge], -1, EAR, BEHIND)
    const shell = head()
    const order = drawOrder([shell, hinge.meshes[0]])
    expect(order.indexOf(hinge.meshes[0])).toBeLessThan(order.indexOf(shell))
  })

  it('draws the solid core of an arm before the see-through shell around it', () => {
    const hinge = arm(glass(), solid())
    applyNearArmClip([hinge], -1, EAR, BEHIND)
    const [shell, core] = hinge.meshes
    const order = drawOrder([shell, core])
    expect(order.indexOf(core)).toBeLessThan(order.indexOf(shell))
  })

  it.each([['glass', glass], ['tinted', tinted]])('leaves the far %s arm to the head', (_, make) => {
    const hinge = arm(make())
    applyNearArmClip([hinge], 1, EAR, BEHIND)
    const shell = head()
    const order = drawOrder([hinge.meshes[0], shell])
    expect(order.indexOf(shell)).toBeLessThan(order.indexOf(hinge.meshes[0]))
  })

  it('leaves the stretch behind the ear to the head', () => {
    const hinge = arm(glass())
    applyNearArmClip([hinge], -1, EAR, BEHIND)
    const behind = hinge.meshes[0].userData.templeBehind
    const shell = head()
    const order = drawOrder([behind, shell])
    expect(order.indexOf(shell)).toBeLessThan(order.indexOf(behind))
  })
})

describe('cloneArmMaterial', () => {
  it('still blends: a tinted arm keeps its opacity and lets the video through', () => {
    const made = cloneArmMaterial(tinted())
    expect(made.opacity).toBe(0.4)
    // three.js switches blending off, and forces alpha to 1, for exactly this pair.
    expect(made.transparent === false && made.blending === THREE.NormalBlending).toBe(false)
    expect(made.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
  })

  it('writes depth, so the front it overlaps does not paint over it', () => {
    expect(cloneArmMaterial(tinted()).depthWrite).toBe(true)
  })

  it('leaves a solid material exactly as a plain clone', () => {
    const source = solid()
    const made = cloneArmMaterial(source)
    expect(made).not.toBe(source)
    expect(isSeeThroughArm(made)).toBe(false)
    expect(made.blending).toBe(THREE.NormalBlending)
    expect(made.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile)
  })

  it('never changes the merchant\'s own material, which the front may share', () => {
    const source = glass()
    cloneArmMaterial(source)
    expect(source.transmission).toBe(0.6)
    expect(source.blending).toBe(THREE.NormalBlending)
  })

  const compile = (material) => {
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <transmission_fragment>\n#include <opaque_fragment>',
    }
    material.onBeforeCompile(shader, null)
    return shader
  }

  it('carries how much light glass lets through into the shader', () => {
    expect(compile(cloneArmMaterial(glass())).uniforms.uArmThrough.value).toBe(0.6)
  })

  it.each([['glass', glass], ['tinted', tinted]])('counts both walls of a double-sided %s arm, as three.js does', (_, make) => {
    const both = make()
    both.side = THREE.DoubleSide
    const [one, two] = [cloneArmMaterial(make()), cloneArmMaterial(both)]
    expect(compile(two).fragmentShader).toContain('bothWalls')
    expect(compile(one).fragmentShader).not.toContain('bothWalls')
    expect(one.customProgramCacheKey()).not.toBe(two.customProgramCacheKey())
  })

  it('mixes glass where three.js does, against the same half-white empty backdrop, so the arm matches the front', () => {
    const { fragmentShader } = compile(cloneArmMaterial(glass()))
    expect(fragmentShader).not.toContain('#include <transmission_fragment>')
    expect(fragmentShader).toContain('vec4 backdrop = vec4(0.5)')
    expect(fragmentShader.indexOf('totalDiffuse = mix(')).toBeLessThan(fragmentShader.indexOf('#include <opaque_fragment>'))
  })

  // Tone mapping runs after the colour is final and is not linear, so opacity
  // has to be applied by the blend, as it is on the front, never before it.
  it('blends glass the way its front is written: raw when opaque, by its alpha when it has one', () => {
    const [clear, faded] = [cloneArmMaterial(glass()), cloneArmMaterial(glass({ transparent: true, opacity: 0.9 }))]
    expect(clear.blendSrc).toBe(THREE.OneFactor)
    expect(clear.defines).toHaveProperty('PREMULTIPLIED_ARM')
    expect(faded.blendSrc).toBe(THREE.SrcAlphaFactor)
    expect(faded.defines).not.toHaveProperty('PREMULTIPLIED_ARM')
  })

  it('carries it over to a clone of a clone, which loses three.js shader hooks', () => {
    const again = cloneArmMaterial(cloneArmMaterial(glass()))
    expect(isSeeThroughArm(again)).toBe(true)
    expect(compile(again).uniforms.uArmThrough.value).toBe(0.6)
  })

  it('keeps a transmission texture: tortoiseshell is fully clear only where the texture says', () => {
    const map = new THREE.Texture()
    const shader = compile(cloneArmMaterial(glass({ transmission: 1, transmissionMap: map })))
    expect(shader.uniforms.uArmThroughMap.value).toBe(map)
    expect(shader.fragmentShader).toContain('texture2D(uArmThroughMap')
  })

  it('does not share a compiled shader between textured and plain glass', () => {
    const plain = cloneArmMaterial(glass())
    const mapped = cloneArmMaterial(glass({ transmissionMap: new THREE.Texture() }))
    expect(plain.customProgramCacheKey()).not.toBe(mapped.customProgramCacheKey())
  })
})
