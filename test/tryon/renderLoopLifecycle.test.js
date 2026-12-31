import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { RenderLoop } from '../../src/core/RenderLoop.js'

describe('RenderLoop model lifecycle', () => {
  it('clears both splay latch keys on a model swap but keeps the measured head', () => {
    const loop = Object.create(RenderLoop.prototype)
    loop.scene = new THREE.Scene()
    loop.glassesRoot = new THREE.Object3D()
    loop.scene.add(loop.glassesRoot)
    loop._headWidthMean = 0.081
    loop._headWidthCount = 90
    loop._splayForWidth = 0.081
    loop._splayForScale = 1.2
    loop.probeEnabled = false

    const next = new THREE.Object3D()
    loop.setGlassesRoot(next)

    expect(loop.glassesRoot).toBe(next)
    expect(loop.scene.children).toContain(next)
    expect(loop._splayForWidth).toBeNull()
    expect(loop._splayForScale).toBeNull()
    expect(loop._headWidthMean).toBe(0.081)
    expect(loop._headWidthCount).toBe(90)
    expect(loop.filtersNeedReset).toBe(true)
  })

  it('warms up with the glasses in view, then leaves an empty picture and everything where it was', () => {
    const loop = Object.create(RenderLoop.prototype)
    loop.renderer = {}
    loop.glassesRoot = new THREE.Object3D()
    loop.glassesRoot.position.set(1, 2, 3)
    loop.faceOccluder = { occluderMesh: new THREE.Object3D() }
    const drawn = []
    loop._render = () => drawn.push([loop.glassesRoot.visible, loop.glassesRoot.position.z < 0, loop.faceOccluder.occluderMesh.visible])
    loop.warmUp()
    expect(drawn).toEqual([[true, true, true], [false, false, false]])
    expect(loop.glassesRoot.position.toArray()).toEqual([1, 2, 3])
    expect(loop.glassesRoot.visible).toBe(true)
  })

  it('is only a head start: a failed warm-up still restores the glasses', () => {
    const loop = Object.create(RenderLoop.prototype)
    loop.renderer = {}
    loop.glassesRoot = new THREE.Object3D()
    loop._render = () => { throw new Error('GPU busy') }
    expect(() => loop.warmUp()).not.toThrow()
    expect(loop.glassesRoot.position.toArray()).toEqual([0, 0, 0])
  })

  it('redraws the reflections when the browser gives the graphics back, or the glasses stay flat grey', () => {
    const loop = Object.create(RenderLoop.prototype)
    loop.canvas = new EventTarget()
    loop.lensEnvironment = { redraw: vi.fn(), dispose: vi.fn() }
    loop.rafId = null
    loop._watchGraphics()
    loop.canvas.dispatchEvent(new Event('webglcontextrestored'))
    loop.canvas.dispatchEvent(new Event('webglcontextrestored'))
    const { redraw } = loop.lensEnvironment
    expect(redraw).toHaveBeenCalledTimes(2)

    // A retry starts a new loop on this same canvas; the old one must keep out of it.
    loop.dispose()
    loop.canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(redraw).toHaveBeenCalledTimes(2)
  })

  it('hands the canvas back clean for a retry', () => {
    const loop = Object.create(RenderLoop.prototype)
    const renderer = { resetState: vi.fn(), dispose: vi.fn() }
    loop.renderer = renderer
    loop.rafId = null
    loop.dispose()
    expect(renderer.resetState).toHaveBeenCalled()
    expect(renderer.dispose).toHaveBeenCalled()
    expect(loop.renderer).toBeNull()
  })

  it('clears head measurements after tracking is reset', () => {
    const loop = Object.create(RenderLoop.prototype)
    loop._headWidthMean = 0.081
    loop._headWidthCount = 90
    loop._splayForWidth = 0.081
    loop._splayForScale = 1
    loop._resetTrackingState()
    expect(loop._headWidthMean).toBeNull()
    expect(loop._headWidthCount).toBe(0)
    expect(loop._splayForWidth).toBeNull()
    expect(loop._splayForScale).toBeNull()
  })
})

it('keeps a generated saddle pinned under both size controls', () => {
  const loop = Object.create(RenderLoop.prototype)
  const pivot = new THREE.Vector3(0, 0.014, -0.005)
  const root = new THREE.Group()
  Object.assign(loop, {
    glassesRoot: root, _urlVerticalOffset: null,
    _openTemples: vi.fn(), _clipNearArm: vi.fn(), _applyGuardOpacity: () => true,
    modelConfig: { generatedAppearance: {}, bridgePivot: pivot },
  })
  function contact(global, local) {
    loop._glassesScaleMultiplier = global
    loop.modelConfig.sizeMultiplier = local
    loop._applyTransform({
      scale: 1.1, position: new THREE.Vector3(0, 0, -0.5),
      quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.5, 0.1)),
    })
    return root.localToWorld(pivot.clone())
  }
  expect(contact(1, 1).distanceTo(contact(1.2, 1.15))).toBeLessThan(1e-8)
})

it('mirrors the light and reflection response for generated models only', () => {
  function sample(reverse, generated) {
    const loop = Object.create(RenderLoop.prototype)
    const material = new THREE.MeshStandardMaterial()
    const data = Uint8Array.from({length: 32 * 18 * 4}, (_, i) =>
      i % 4 === 3 ? 255 : ((i % 128 < 64) === reverse ? 70 : 180))
    Object.assign(loop, {
      modelConfig: generated ? { generatedAppearance: {} } : {},
      lightEstimateEnabled: true, video: { readyState: 4, videoWidth: 640 },
      _lightCtx: { drawImage() {}, getImageData: () => ({ data }) },
      lightSmoother: { push: value => value },
      _baseEnvIntensity: new Map([[material, 0.15]]),
      contactShadow: { config: { elevationDeg: 20, azimuthDeg: 0 }, direction: {x:0} },
    })
    loop._sampleRoomLight(500)
    return [material.envMapRotation.y, loop.contactShadow.direction.x]
  }
  const left = sample(false, true)
  expect(left.every(v => Math.abs(v) > 0.01)).toBe(true)
  expect(sample(true, true)).toEqual(left.map(v => -v))
  expect(sample(false, false)).toEqual([0,0])
})
