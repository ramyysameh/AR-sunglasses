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
