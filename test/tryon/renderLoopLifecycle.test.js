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

  it('warms up with the glasses in view, then leaves an empty picture and everything where it was', async () => {
    const loop = Object.create(RenderLoop.prototype)
    loop.renderer = {}
    loop._compilePrograms = async () => {}
    loop.glassesRoot = new THREE.Object3D()
    loop.glassesRoot.position.set(1, 2, 3)
    loop.faceOccluder = { occluderMesh: new THREE.Object3D() }
    const drawn = []
    loop._render = () => drawn.push([loop.glassesRoot.visible, loop.glassesRoot.position.z < 0, loop.faceOccluder.occluderMesh.visible])
    await loop.warmUp()
    expect(drawn).toEqual([[true, true, true], [false, false, false]])
    expect(loop.glassesRoot.position.toArray()).toEqual([1, 2, 3])
    expect(loop.glassesRoot.visible).toBe(true)
  })

  it('is only a head start: a failed warm-up still restores the glasses', async () => {
    const loop = Object.create(RenderLoop.prototype)
    loop.renderer = {}
    loop.glassesRoot = new THREE.Object3D()
    loop._render = () => { throw new Error('GPU busy') }
    await expect(loop.warmUp()).resolves.toBeUndefined()
    expect(loop.glassesRoot.position.toArray()).toEqual([0, 0, 0])
  })

  describe('compiling ahead of the first draw', () => {
    const setUp = () => {
      const loop = Object.create(RenderLoop.prototype)
      const order = []
      const program = { ready: false, isReady: () => program.ready }
      loop.renderer = { compile: () => order.push('compile'), info: { programs: [program] } }
      loop.glassesRoot = new THREE.Object3D()
      loop._ensureContactShadow = () => order.push('shadow')
      loop.lensSeeThrough = { patchMaterials: () => order.push('lens fade') }
      loop._render = () => order.push('draw')
      return { loop, order, program }
    }

    it('has what changes the programs in place first, and draws only when they are ready', async () => {
      const { loop, order, program } = setUp()
      const warm = loop.warmUp()
      await new Promise((resolve) => { setTimeout(resolve, 30) })
      expect(order).toEqual(['shadow', 'lens fade', 'compile'])
      program.ready = true
      await warm
      expect(order.slice(3)).toEqual(['draw', 'draw'])
    })

    it('stops when the try-on is closed for good meanwhile', async () => {
      const { loop, order } = setUp()
      const warm = loop.warmUp()
      loop.renderer = null
      await warm
      expect(order).not.toContain('draw')
    })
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
