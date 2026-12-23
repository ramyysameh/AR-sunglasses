import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { buildFaceArt, faceSvg } from '../app/engraveFace.server.js'
import { engraveTexture, renderCloseUp, renderOnModel } from '../app/engravePreview.server.js'

const fx = (name) => readFileSync(new URL(`./fixtures/engrave/${name}`, import.meta.url))

const template = {
  shape: 'circle',
  outerWmm: 30,
  outerHmm: 30,
  areaWmm: 26,
  areaHmm: 26,
  holeDmm: 2,
  holeOffsetMm: 2.5,
  border: 'none',
  includeOutline: true,
  mirror: false,
  hairlineMm: 0.1,
  rimFontMm: 2.6,
}

const raw = async (buf) => {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, w: info.width, h: info.height }
}
const px = ({ data, w }, x, y) => [0, 1, 2].map((c) => data[(Math.round(y) * w + Math.round(x)) * 3 + c])
const maxDiff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))

let textSvg
let blankSvg
beforeAll(async () => {
  const { designD } = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa' } })
  textSvg = faceSvg({ template, designD, mode: 'preview' })
  blankSvg = faceSvg({ template, designD: '', mode: 'preview' })
})

describe('engraveTexture', () => {
  it('is a transparent RGBA PNG with dark #2b2b2b lines at 85% alpha', async () => {
    const png = await engraveTexture(textSvg, 600)
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(info.format ?? 'raw').toBeTruthy()
    expect(Math.max(info.width, info.height)).toBe(600)
    expect((await sharp(png).metadata()).format).toBe('png')
    let darkest = null
    let corner = data[3]
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] >= 216 && data[i] < 0x40) darkest = data.subarray(i, i + 4)
    }
    expect(corner).toBe(0) // outside the design is transparent
    expect(darkest).not.toBeNull()
    expect([darkest[0], darkest[1], darkest[2]]).toEqual([0x2b, 0x2b, 0x2b])
    expect(darkest[3]).toBe(Math.round(255 * 0.85))
  })

  it('a blank face is fully transparent', async () => {
    const { data } = await sharp(await engraveTexture(blankSvg, 300)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(0)
  })
})

describe('renderCloseUp', () => {
  const photo = fx('blank-closeup.jpg')
  const mark = { cx: 400, cy: 400, rx: 300, ry: 300, rot: 0 }

  it('engraves the face inside the mark and leaves the rest of the photo alone', async () => {
    const out = await renderCloseUp({ photo, mark, svg: textSvg })
    expect((await sharp(out).metadata()).format).toBe('jpeg')
    const meta = await sharp(out).metadata()
    expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(1200)
    const src = await raw(photo)
    const dst = await raw(out)
    expect(dst.w).toBe(src.w)
    // some pixel inside the engraved area is noticeably darker than the source
    let darker = 0
    for (let y = 150; y < 650; y += 2) {
      for (let x = 150; x < 650; x += 2) {
        if (px(src, x, y)[0] - px(dst, x, y)[0] > 40) darker++
      }
    }
    expect(darker).toBeGreaterThan(200)
    // outside the ellipse: unchanged within JPEG noise
    const outside = [[10, 10], [790, 10], [10, 790], [790, 790], [400, 20], [400, 780], [30, 400], [770, 400], [60, 120], [740, 700]]
    for (const [x, y] of outside) expect(maxDiff(px(src, x, y), px(dst, x, y))).toBeLessThanOrEqual(2)
  })

  it('a blank face leaves the photo as it was', async () => {
    const out = await renderCloseUp({ photo, mark, svg: blankSvg })
    const src = await raw(photo)
    const dst = await raw(out)
    let sum = 0
    for (let i = 0; i < src.data.length; i++) sum += Math.abs(src.data[i] - dst.data[i])
    expect(sum / src.data.length).toBeLessThan(1)
  })

  it('downsizes a large photo to 1200 px on the long side', async () => {
    const big = await sharp(photo).resize(1800, 1800).jpeg().toBuffer()
    const out = await renderCloseUp({ photo: big, mark: { cx: 900, cy: 900, rx: 600, ry: 600, rot: 0 }, svg: textSvg })
    const meta = await sharp(out).metadata()
    expect(meta.width).toBe(1200)
  })
})

describe('renderOnModel', () => {
  const photo = fx('model.jpg')
  const base = { cx: 450, cy: 600, rx: 120, ry: 90 }

  it('rotation changes the result', async () => {
    const a = await renderOnModel({ photo, ellipse: { ...base, rot: 0 }, svg: textSvg })
    const b = await renderOnModel({ photo, ellipse: { ...base, rot: 30 }, svg: textSvg })
    expect(Buffer.compare(a, b)).not.toBe(0)
    const ra = await raw(a)
    const rb = await raw(b)
    let diff = 0
    for (let i = 0; i < ra.data.length; i++) diff += Math.abs(ra.data[i] - rb.data[i])
    expect(diff / ra.data.length).toBeGreaterThan(0.01)
  })

  it('leaves pixels beyond max(rx, ry) of the centre unchanged', async () => {
    const out = await renderOnModel({ photo, ellipse: { ...base, rot: 30 }, svg: textSvg })
    expect(Math.max((await sharp(out).metadata()).width, (await sharp(out).metadata()).height)).toBeLessThanOrEqual(1400)
    const src = await raw(photo)
    const dst = await raw(out)
    const R = Math.max(base.rx, base.ry) + 3
    let checked = 0
    for (let y = 0; y < src.h; y += 7) {
      for (let x = 0; x < src.w; x += 7) {
        if (Math.hypot(x - base.cx, y - base.cy) > R) {
          expect(maxDiff(px(src, x, y), px(dst, x, y))).toBeLessThanOrEqual(2)
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('an ellipse that runs off the photo edge still renders', async () => {
    const out = await renderOnModel({ photo, ellipse: { cx: 20, cy: 30, rx: 100, ry: 100, rot: 15 }, svg: textSvg })
    expect((await sharp(out).metadata()).format).toBe('jpeg')
  })
})

describe('photo handling', () => {
  it('reads an EXIF-rotated photo upright, and puts the mark on the upright pixels', async () => {
    const photo = fx('portrait-exif6.jpg')
    const meta = await sharp(photo).metadata()
    expect(meta.orientation).toBe(6)
    const upright = await sharp(photo).rotate().toBuffer({ resolveWithObject: true })
    const { width: W, height: H } = upright.info
    const mark = { cx: W / 2, cy: H / 2, rx: Math.min(W, H) / 3, ry: Math.min(W, H) / 3, rot: 0 }
    const out = await renderOnModel({ photo, ellipse: mark, svg: textSvg })
    const o = await sharp(out).metadata()
    expect([o.width, o.height]).toEqual([W, H])
    const src = await raw(upright.data)
    const dst = await raw(out)
    let changed = 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (maxDiff(px(src, x, y), px(dst, x, y)) > 30) {
      changed++
      expect(Math.hypot(x - mark.cx, y - mark.cy)).toBeLessThanOrEqual(mark.rx + 3)
    }
    expect(changed).toBeGreaterThan(0)
  })

  it('rejects a mark far larger than the photo', async () => {
    const photo = fx('blank-closeup.jpg')
    await expect(renderCloseUp({ photo, mark: { cx: 400, cy: 400, rx: 8000, ry: 8000, rot: 0 }, svg: textSvg })).rejects.toMatchObject({ code: 'BAD_MARK' })
    await expect(renderOnModel({ photo, ellipse: { cx: 400, cy: 400, rx: 100, ry: 1700, rot: 0 }, svg: textSvg })).rejects.toMatchObject({ code: 'BAD_MARK' })
  })

  it('renders a 4000x3000 photo down to the cap', async () => {
    const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 150, g: 140, b: 130 } } }).jpeg().toBuffer()
    const out = await renderOnModel({ photo: big, ellipse: { cx: 2000, cy: 1500, rx: 600, ry: 500, rot: 10 }, svg: textSvg })
    const m = await sharp(out).metadata()
    expect([m.width, m.height]).toEqual([1400, 1050])
    const src = await raw(await sharp(big).resize(1400, 1050).jpeg().toBuffer())
    const dst = await raw(out)
    let darker = 0
    for (let y = 400; y < 650; y += 2) for (let x = 500; x < 900; x += 2) if (px(src, x, y)[0] - px(dst, x, y)[0] > 40) darker++
    expect(darker).toBeGreaterThan(100)
  })
})
