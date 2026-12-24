import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { GlassesModelLoader } from '../../src/models/GlassesModelLoader.js'
import { registerRuntimeGlassesConfig } from '../../src/config/arConfig.js'
import { isLensMesh } from '../../src/core/contactShadow.js'

const part = (name, geometry, material, x = 0) => {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.position.x = x
  return mesh
}

async function load(...parts) {
  const configKey = 'lens-loading-test'
  registerRuntimeGlassesConfig(configKey, {})
  const loader = new GlassesModelLoader()
  loader.loader = { parseAsync: vi.fn(async () => ({ scene: new THREE.Group().add(...parts) })) }
  const model = await loader.load('/models/a.glb', configKey, { bytes: Promise.resolve(new ArrayBuffer(8)) })
  return (name) => model.getObjectByName(name)
}

const metal = () => new THREE.MeshPhysicalMaterial({ name: 'Black polished metal', color: 0x000000 })
const temple = (material) => part('Temple', new THREE.BoxGeometry(0.145, 0.004, 0.14), material)
const lenses = (name, material) => [-0.036, 0.036].map((x, i) => part(`${name}_${i}`, new THREE.CircleGeometry(0.024, 24), material, x))

describe('GlassesModelLoader lenses', () => {
  it('keeps the frame solid when small lens mounts are made of the same metal', async () => {
    const shared = metal()
    const get = await load(temple(shared), part('LensMount', new THREE.BoxGeometry(0.003, 0.003, 0.003), shared),
      ...lenses('Lens', new THREE.MeshPhysicalMaterial({ name: 'Orange', transmission: 0.96 })))
    expect(get('Temple').material.transparent).toBe(false)
    expect(get('LensMount').material.transparent).toBe(false)
    expect(get('Lens_0').material.transparent).toBe(true)
  })

  it('makes unnamed lenses see-through, without the frame they share a material with', async () => {
    const shared = metal()
    const rim = part('Object_1', new THREE.RingGeometry(0.06, 0.072, 32), shared)
    const get = await load(temple(shared), rim, ...lenses('Object_2', shared))
    expect(get('Object_2_0').material.transparent).toBe(true)
    expect(get('Object_2_0').material.opacity).toBeLessThan(1)
    expect(get('Object_1').material.transparent).toBe(false)
    expect(get('Temple').material.transparent).toBe(false)
    // The copy handed out still knows, for the shadow and the see-through mask.
    expect(isLensMesh(get('Object_2_0'))).toBe(true)
    expect(isLensMesh(get('Object_1'))).toBe(false)
  })
})
