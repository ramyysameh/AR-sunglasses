import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import {
  normalisePhoto,
  LINE_ART_PROMPTS,
  renderLineArt,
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
