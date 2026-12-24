import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

const fetchModelBytes = vi.hoisted(() => vi.fn())
vi.mock('../../src/models/modelDownload.js', () => ({ fetchModelBytes }))

const { GlassesModelLoader } = await import('../../src/models/GlassesModelLoader.js')

function loaderWithStubbedGltf() {
  const loader = new GlassesModelLoader()
  loader.loader = { parseAsync: vi.fn(async () => ({ scene: new THREE.Group() })) }
  return loader
}

beforeEach(() => fetchModelBytes.mockReset())

describe('GlassesModelLoader model bytes', () => {
  it('parses bytes downloaded ahead of time instead of requesting the model again', async () => {
    const loader = loaderWithStubbedGltf()
    const bytes = new ArrayBuffer(8)

    await loader.load('/models/abc.glb', undefined, { bytes: Promise.resolve(bytes) })

    expect(loader.loader.parseAsync).toHaveBeenCalledWith(bytes, '/models/')
    expect(fetchModelBytes).not.toHaveBeenCalled()
  })

  it('passes on a failed early download, which has already been retried', async () => {
    const failure = new Error('no glasses')
    const load = loaderWithStubbedGltf().load('/models/abc.glb', undefined, { bytes: Promise.reject(failure) })

    await expect(load).rejects.toBe(failure)
    expect(fetchModelBytes).not.toHaveBeenCalled()
  })

  it('downloads the model itself when given no bytes', async () => {
    const loader = loaderWithStubbedGltf()
    const bytes = new ArrayBuffer(8)
    fetchModelBytes.mockResolvedValue(bytes)

    await loader.load('/models/abc.glb')

    expect(fetchModelBytes).toHaveBeenCalledWith('/models/abc.glb')
    expect(loader.loader.parseAsync).toHaveBeenCalledWith(bytes, '/models/')
  })
})
