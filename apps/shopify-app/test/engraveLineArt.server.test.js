import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import {
  normalisePhoto,
  LINE_ART_PROMPTS,
  renderLineArt,
  portraitBitmap,
  toBitmap,
  traceToPaths,
} from '../app/engraveLineArt.server.js'
import { PHOTO_MODEL, setPhotoClient } from '../app/photoTryon.server.js'

const fx = (name) => readFileSync(new URL(`./fixtures/engrave/${name}`, import.meta.url))

afterEach(() => setPhotoClient(null))

describe('normalisePhoto', () => {
  it('applies EXIF orientation (landscape-stored file comes out portrait)', async () => {
    const out = await normalisePhoto(fx('portrait-exif6.jpg'))
    expect(out.width).toBeLessThan(out.height)
    const meta = await sharp(out.bytes).metadata()
    expect(meta.format).toBe('png')
    expect([meta.width, meta.height]).toEqual([out.width, out.height])
  })

  it('downsizes so the longest side is at most 1536', async () => {
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#888' } }).png().toBuffer()
    const out = await normalisePhoto(big)
    expect(Math.max(out.width, out.height)).toBe(1536)
  })

  it('rejects non-images with BAD_PHOTO', async () => {
    await expect(normalisePhoto(Buffer.from('not an image'))).rejects.toMatchObject({ code: 'BAD_PHOTO' })
  })

  it('rejects photos whose shortest side is under 256px with BAD_PHOTO', async () => {
    await expect(normalisePhoto(fx('tiny.png'))).rejects.toMatchObject({ code: 'BAD_PHOTO' })
  })
})

describe('toBitmap', () => {
  it('outputs only pure black and white pixels, square', async () => {
    const png = await toBitmap(fx('lineart-grey.png'))
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
    expect(info.width).toBe(info.height)
    const values = new Set(data)
    expect([...values].every((v) => v === 0 || v === 255)).toBe(true)
    expect(values.has(0)).toBe(true)
  })
})

// A bust: a round head on wide shoulders that run off the bottom of the image.
const bust = ({ width = 600, head = '<circle cx="300" cy="170" r="110"/>' } = {}) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="600"><rect width="100%" height="100%" fill="#fff"/>${head}<rect y="380" width="${width}" height="220"/></svg>`,
    ),
  ).png().toBuffer()

// Ink pixels as [x, y] with the inscribed circle's radius as 1, y down from its centre.
const inkPoints = async (png) => {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true })
  expect(info.width).toBe(info.height)
  const r = info.width / 2
  const out = []
  for (let i = 0; i < info.width * info.height; i++) {
    if (data[i * info.channels] < 128) out.push([((i % info.width) + 0.5 - r) / r, (Math.floor(i / info.width) + 0.5 - r) / r])
  }
  return out
}

describe('portraitBitmap', () => {
  it('fills the circle: head whole near the top, shoulders cut by the circle', async () => {
    const pts = await inkPoints(await portraitBitmap(await bust(), { inner: 1, openBelow: 1 }))
    expect(Math.max(...pts.map(([x, y]) => Math.hypot(x, y)).filter((d) => d > 0.9), 0)).toBeLessThanOrEqual(1)
    const ys = pts.map(([, y]) => y)
    const top = ys.reduce((m, y) => Math.min(m, y), 1)
    expect(top).toBeGreaterThan(-1)
    expect(top).toBeLessThan(-0.9)
    expect(ys.reduce((m, y) => Math.max(m, y), -1)).toBeGreaterThan(0.98)
    // The head is not cut: it is still as wide as it is tall (220 x 220 in the drawing).
    const gap = pts.filter(([, y]) => y < 0.2)
    const w = gap.reduce((m, [x]) => Math.max(m, x), -1) - gap.reduce((m, [x]) => Math.min(m, x), 1)
    const h = gap.reduce((m, [, y]) => Math.max(m, y), -1) - top
    expect(w / h).toBeCloseTo(1, 1)
  })

  it('keeps the head under rim text while the body still reaches the edge', async () => {
    const area = { inner: 0.68, openBelow: -0.4 }
    const pts = await inkPoints(await portraitBitmap(await bust(), area))
    for (const [x, y] of pts) {
      if (y < area.openBelow) expect(Math.hypot(x, y)).toBeLessThanOrEqual(area.inner)
    }
    expect(pts.some(([x, y]) => y > 0 && Math.hypot(x, y) > 0.95)).toBe(true)
  })

  it('returns null when the heads fit at no useful size', async () => {
    const heads = '<rect width="2400" height="300" y="20"/>'
    expect(await portraitBitmap(await bust({ width: 2400, head: heads }), { inner: 1, openBelow: 1 })).toBeNull()
  })

  it('tags a blank drawing EMPTY_LINE_ART', async () => {
    const white = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } }).png().toBuffer()
    await expect(portraitBitmap(white, { inner: 1, openBelow: 1 })).rejects.toMatchObject({ code: 'EMPTY_LINE_ART' })
  })
})

describe('blank / garbage line art', () => {
  it('toBitmap tags undecodable output AI_FAILED', async () => {
    await expect(toBitmap(Buffer.from('garbage'))).rejects.toMatchObject({ code: 'AI_FAILED' })
  })
  it('toBitmap tags an all-white image EMPTY_LINE_ART', async () => {
    const white = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } }).png().toBuffer()
    await expect(toBitmap(white)).rejects.toMatchObject({ code: 'EMPTY_LINE_ART' })
  })
  it('traceToPaths tags a blank bitmap EMPTY_LINE_ART', async () => {
    const white = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } }).png().toBuffer()
    await expect(traceToPaths(white)).rejects.toMatchObject({ code: 'EMPTY_LINE_ART' })
  })
})

describe('traceToPaths', () => {
  it('returns a square viewBox and clean path data', async () => {
    const { d, viewBox } = await traceToPaths(await toBitmap(fx('lineart-grey.png')))
    expect(d.startsWith('M')).toBe(true)
    expect(d).not.toContain('NaN')
    expect(viewBox[0]).toBe(0)
    expect(viewBox[1]).toBe(0)
    expect(viewBox[2]).toBe(viewBox[3])
  })
})

describe('renderLineArt', () => {
  const fakeClient = (usage = { input_tokens: 5, output_tokens: 7 }) => {
    const edit = vi.fn(async () => ({ data: [{ b64_json: Buffer.from('PNGBYTES').toString('base64') }], usage }))
    setPhotoClient({ images: { edit } })
    return edit
  }

  it.each([['person'], ['logo']])('makes one images.edit call with the %s prompt', async (kind) => {
    const edit = fakeClient()
    const onUsage = vi.fn()
    const out = await renderLineArt({ photo: fx('tiny.png'), kind, onUsage })
    expect(edit).toHaveBeenCalledTimes(1)
    const args = edit.mock.calls[0][0]
    expect(args.model).toBe(PHOTO_MODEL)
    expect(args.prompt).toBe(LINE_ART_PROMPTS[kind])
    expect(args.size).toBe('1024x1024')
    expect(args.background).toBe('opaque')
    expect(onUsage).toHaveBeenCalledWith({ input_tokens: 5, output_tokens: 7 }, PHOTO_MODEL)
    expect(out.toString()).toBe('PNGBYTES')
  })

  it('reports a returned call as billed even when the response has no usage field', async () => {
    setPhotoClient({ images: { edit: async () => ({ data: [{ b64_json: Buffer.from('PNG').toString('base64') }] }) } })
    const onUsage = vi.fn()
    await renderLineArt({ photo: fx('tiny.png'), kind: 'person', onUsage })
    expect(onUsage).toHaveBeenCalledTimes(1)
    expect(onUsage).toHaveBeenCalledWith(null, PHOTO_MODEL)
    // a returned call with no image still billed
    setPhotoClient({ images: { edit: async () => ({ data: [] }) } })
    const again = vi.fn()
    await expect(renderLineArt({ photo: fx('tiny.png'), kind: 'person', onUsage: again })).rejects.toMatchObject({ code: 'AI_FAILED' })
    expect(again).toHaveBeenCalledWith(null, PHOTO_MODEL)
    // a thrown call never reports
    setPhotoClient({ images: { edit: async () => { throw new Error('boom') } } })
    const never = vi.fn()
    await expect(renderLineArt({ photo: fx('tiny.png'), kind: 'person', onUsage: never })).rejects.toBeTruthy()
    expect(never).not.toHaveBeenCalled()
  })

  it('asks for bold solid portraits, never hatching (the client engraves them ~25 mm wide)', () => {
    expect(LINE_ART_PROMPTS.person).toMatch(/solid black/)
    expect(LINE_ART_PROMPTS.person).toMatch(/Never use hatching/)
    expect(LINE_ART_PROMPTS.person).toMatch(/likeness must stay faithful/)
  })

  it('has distinct prompts and rejects an unknown kind', async () => {
    expect(LINE_ART_PROMPTS.person).not.toBe(LINE_ART_PROMPTS.logo)
    fakeClient()
    await expect(renderLineArt({ photo: fx('tiny.png'), kind: 'dog' })).rejects.toBeTruthy()
  })

  it('tags content-policy refusals PHOTO_REFUSED', async () => {
    setPhotoClient({ images: { edit: async () => { throw Object.assign(new Error('rejected by safety system'), { status: 400 }) } } })
    await expect(renderLineArt({ photo: fx('tiny.png'), kind: 'person' })).rejects.toMatchObject({ code: 'PHOTO_REFUSED' })
  })

  it('tags OpenAI failures AI_FAILED', async () => {
    setPhotoClient({ images: { edit: async () => { throw new Error('boom') } } })
    await expect(renderLineArt({ photo: fx('tiny.png'), kind: 'person' })).rejects.toMatchObject({ code: 'AI_FAILED' })
  })
})
