import { afterEach, describe, expect, it, vi } from 'vitest'
import { RenderLoop } from '../../src/core/RenderLoop.js'

afterEach(() => { vi.unstubAllGlobals() })

function setup(over = {}) {
  const calls = []
  const ctx = {
    globalCompositeOperation: 'source-over',
    setTransform: (...m) => calls.push(['transform', ...m]),
    resetTransform: () => calls.push(['reset']),
    drawImage: (image, ...box) => calls.push([image.name, ctx.globalCompositeOperation, ...box]),
  }
  const out = { getContext: () => ctx }
  vi.stubGlobal('document', { createElement: () => out })
  const loop = Object.assign(Object.create(RenderLoop.prototype), {
    running: true,
    glassesRoot: { visible: true },
    video: { name: 'video', videoWidth: 1280, videoHeight: 720 },
    canvas: { name: 'glasses', width: 400, height: 600 },
    lensFilter: null,
    _render: () => calls.push(['render']),
    ...over,
  })
  return { loop, calls, out }
}

describe('RenderLoop.picture', () => {
  it('stacks the mirrored, cropped camera and a freshly drawn frame of the glasses', () => {
    const { loop, calls, out } = setup()
    expect(loop.picture()).toBe(out)
    expect(out).toMatchObject({ width: 400, height: 600 })
    expect(calls[0]).toEqual(['render'])
    expect(calls[1]).toEqual(['transform', -1, 0, 0, 1, 400, 0])
    const [, , x, y, w, h] = calls[2]
    expect([x, y, w, h].map(Math.round)).toEqual([-333, 0, 1067, 600])
    expect(calls.at(-1)).toEqual(['glasses', 'source-over', 0, 0])
  })

  it('multiplies a colour-filter lens, as the page does', () => {
    const { loop, calls } = setup({ lensFilter: { showing: true, canvas: { name: 'tint' } } })
    loop.picture()
    expect(calls).toContainEqual(['tint', 'multiply', 0, 0, 400, 600])
    expect(calls.at(-1)[1]).toBe('source-over')
  })

  it.each([
    ['the glasses are hidden', { glassesRoot: { visible: false } }],
    ['the try-on has stopped', { running: false }],
    ['the camera has no picture', { video: { videoWidth: 0 } }],
  ])('is null while %s', (_, over) => {
    expect(setup(over).loop.picture()).toBeNull()
  })
})
