import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { buildFaceArt, faceSvg, layoutRim, mapPath, orientForNonzero, pathPoints } from '../app/engraveFace.server.js'
import { toBitmap, traceToPaths } from '../app/engraveLineArt.server.js'

const fx = (name) => readFileSync(new URL(`./fixtures/engrave/${name}`, import.meta.url))

const circle30 = (over = {}) => ({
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
  ...over,
})

const bar = (over = {}) => ({
  shape: 'bar',
  outerWmm: 50,
  outerHmm: 12,
  areaWmm: 44,
  areaHmm: 8,
  holeDmm: 2.5,
  holeOffsetMm: 3,
  border: 'none',
  includeOutline: true,
  mirror: false,
  hairlineMm: 0.1,
  rimFontMm: 2.6,
  ...over,
})

const group = (svg, id) => svg.match(new RegExp(`<g id="${id}"[^>]*>([\\s\\S]*?)</g>`))
const groupTag = (svg, id) => svg.match(new RegExp(`<g id="${id}"[^>]*>`))?.[0]
const pathDs = (inner) => [...inner.matchAll(/<path\b[^>]*\sd="([^"]*)"/g)].map((m) => m[1])
const numbers = (d) => (d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
const maxDist = (d, cx, cy) => Math.max(...pathPoints(d).map(([x, y]) => Math.hypot(x - cx, y - cy)))

let traced
beforeAll(async () => {
  traced = await traceToPaths(await toBitmap(fx('lineart-grey.png')))
})

describe('mapPath', () => {
  it('maps every point of absolute M/L/C/Q/Z paths, expanding implicit repeats', () => {
    const out = mapPath('M 1 2 L 3 4 5 6 C 1 1, 2 2, 3 3 Q 4 4 5 5Z', (x, y) => [x + 10, y * 2])
    expect(out).toBe('M11 4L13 8L15 12C11 2 12 4 13 6Q14 8 15 10Z')
  })

  it('refuses relative or arc commands it cannot map', () => {
    expect(() => mapPath('m 1 2 l 3 4', (x, y) => [x, y])).toThrow(expect.objectContaining({ code: 'BAD_PATH' }))
    expect(() => mapPath('M 0 0 A 1 1 0 0 1 2 2', (x, y) => [x, y])).toThrow(expect.objectContaining({ code: 'BAD_PATH' }))
  })
})

describe('orientForNonzero', () => {
  // Black pixels of a path rendered with a given fill rule.
  const ink = async (d, w, h, rule) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000" fill-rule="${rule}"/></svg>`
    const { data } = await sharp(Buffer.from(svg)).greyscale().raw().toBuffer({ resolveWithObject: true })
    return data.reduce((n, v) => n + (v < 128 ? 1 : 0), 0)
  }

  it('makes potrace art (drawn even-odd) fill the same under nonzero', async () => {
    const [, , w, h] = traced.viewBox
    const evenodd = await ink(traced.d, w, h, 'evenodd')
    expect(await ink(traced.d, w, h, 'nonzero')).toBeGreaterThan(evenodd * 1.5) // as traced: holes fill in
    const fixed = orientForNonzero(traced.d)
    expect(await ink(fixed, w, h, 'nonzero')).toBe(evenodd)
    expect(await ink(fixed, w, h, 'evenodd')).toBe(evenodd)
  })

  it('reverses a hole drawn in the same direction as its outer contour', () => {
    const same = 'M0 0L10 0L10 10L0 10Z M2 2L8 2L8 8L2 8Z'
    expect(orientForNonzero(same)).toBe('M0 0L10 0L10 10L0 10ZM2 8L8 8L8 2L2 2Z')
  })
})

describe('faceSvg: text face on a Ø30 medallion', () => {
  it('file SVG is real size with a red hairline guide layer and design inside [2, 28]', async () => {
    const template = circle30()
    const { designD } = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa' } })
    const svg = faceSvg({ template, designD, mode: 'file' })
    expect(svg).toContain('width="30mm"')
    expect(svg).toContain('height="30mm"')
    expect(svg).toContain('viewBox="0 0 30 30"')
    const guideTag = groupTag(svg, 'guide')
    expect(guideTag).toBeTruthy()
    expect(guideTag).toContain('stroke="#FF0000"')
    expect(guideTag).toContain('stroke-width="0.1"')
    expect(svg).toContain('GUIDE - do not engrave')
    const design = group(svg, 'design')
    expect(groupTag(svg, 'design')).toContain('fill="#000"')
    expect(groupTag(svg, 'design')).toContain('fill-rule="nonzero"')
    const ns = pathDs(design[1]).flatMap(numbers)
    expect(ns.length).toBeGreaterThan(20)
    for (const n of ns) {
      expect(n).toBeGreaterThanOrEqual(2)
      expect(n).toBeLessThanOrEqual(28)
    }
  })

  it('omits the guide layer when includeOutline is false', async () => {
    const template = circle30({ includeOutline: false })
    const { designD } = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa' } })
    expect(faceSvg({ template, designD, mode: 'file' })).not.toContain('id="guide"')
  })

  it('mirror flips the file (design and guide) but never the preview, which has no guide', async () => {
    const template = circle30({ mirror: true })
    const { designD } = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa' } })
    const file = faceSvg({ template, designD, mode: 'file' })
    const preview = faceSvg({ template, designD, mode: 'preview' })
    expect(groupTag(file, 'design')).toContain('transform="matrix(-1 0 0 1 30 0)"')
    expect(groupTag(file, 'guide')).toContain('transform="matrix(-1 0 0 1 30 0)"')
    expect(preview).not.toContain('transform=')
    expect(preview).not.toContain('id="guide"')
  })

  it('preview and file carry exactly the same design paths', async () => {
    const template = circle30({ mirror: true, border: 'double' })
    const { designD } = await buildFaceArt({ template, face: { kind: 'photo', photoKind: 'person', rimText: 'Ahmed 2007' }, traced })
    const file = faceSvg({ template, designD, mode: 'file' })
    const preview = faceSvg({ template, designD, mode: 'preview' })
    expect(group(file, 'design')[1]).toBe(group(preview, 'design')[1])
  })

  it('draws ring and double borders as 0.4 mm black strokes in the design group', async () => {
    const ring = faceSvg({ template: circle30({ border: 'ring' }), designD: '', mode: 'preview' })
    const rings = [...group(ring, 'design')[1].matchAll(/<path\b[^>]*stroke-width="0.4"[^>]*>/g)]
    expect(rings).toHaveLength(1)
    expect(rings[0][0]).toContain('stroke="#000"')
    // ring radius = 13 + 0.6 = 13.6, centred on (15, 15)
    const d = rings[0][0].match(/\sd="([^"]*)"/)[1]
    const xs = pathPoints(d).map(([x]) => x)
    expect(Math.min(...xs)).toBeCloseTo(1.4, 3)
    expect(Math.max(...xs)).toBeCloseTo(28.6, 3)
    const dbl = faceSvg({ template: circle30({ border: 'double' }), designD: '', mode: 'preview' })
    expect([...group(dbl, 'design')[1].matchAll(/stroke-width="0.4"/g)]).toHaveLength(2)
  })

  it('rejects an unknown mode', () => {
    expect(() => faceSvg({ template: circle30(), designD: '', mode: 'print' })).toThrow(expect.objectContaining({ code: 'BAD_MODE' }))
  })
})

describe('buildFaceArt', () => {
  it('blank face has no design', async () => {
    expect(await buildFaceArt({ template: circle30(), face: { kind: 'blank' } })).toMatchObject({ designD: '' })
  })

  it('blank text throws TEXT_EMPTY', async () => {
    await expect(buildFaceArt({ template: circle30(), face: { kind: 'text', text: '   ', style: 'naskh' } })).rejects.toMatchObject({
      code: 'TEXT_EMPTY',
    })
  })

  it('text with a date line stays inside the engraving circle, date line smaller and below', async () => {
    const template = circle30()
    const plain = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa' } })
    const dated = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa', dateLine: '26/4/2007' } })
    expect(maxDist(dated.designD, 15, 15)).toBeLessThanOrEqual(13 + 1e-6)
    expect(maxDist(plain.designD, 15, 15)).toBeLessThanOrEqual(13 + 1e-6)
    expect(dated.layout.dateSizeMm).toBeCloseTo(dated.layout.sizeMm * 0.6, 6)
    expect(dated.designD.length).toBeGreaterThan(plain.designD.length)
  })

  it('long text on a bar stays inside the area rectangle', async () => {
    const template = bar()
    const { designD } = await buildFaceArt({ template, face: { kind: 'text', text: 'Mohammed Abdelrahman', style: 'latin' } })
    for (const [x, y] of pathPoints(designD)) {
      expect(x).toBeGreaterThanOrEqual(3 - 1e-6)
      expect(x).toBeLessThanOrEqual(47 + 1e-6)
      expect(y).toBeGreaterThanOrEqual(2 - 1e-6)
      expect(y).toBeLessThanOrEqual(10 + 1e-6)
    }
  })

  it('photo without rim text fills the engraving circle without leaving it', async () => {
    const { designD } = await buildFaceArt({ template: circle30(), face: { kind: 'photo', photoKind: 'logo' }, traced })
    const m = maxDist(designD, 15, 15)
    expect(m).toBeLessThanOrEqual(13 + 1e-6)
    expect(m).toBeGreaterThan(12.8)
  })

  it('photo on a bar fits the area rectangle', async () => {
    const { designD } = await buildFaceArt({ template: bar(), face: { kind: 'photo', photoKind: 'logo' }, traced })
    for (const [x, y] of pathPoints(designD)) {
      expect(x).toBeGreaterThanOrEqual(3 - 1e-6)
      expect(x).toBeLessThanOrEqual(47 + 1e-6)
      expect(y).toBeGreaterThanOrEqual(2 - 1e-6)
      expect(y).toBeLessThanOrEqual(10 + 1e-6)
    }
  })

  it('photo with rim text: rim ink inside the engraving circle, photo inside the inner circle', async () => {
    const template = circle30()
    const rimText = 'ومن يتوكل على الله فهو حسبه'
    const { designD, layout } = await buildFaceArt({ template, face: { kind: 'photo', photoKind: 'person', rimText }, traced })
    expect(maxDist(designD, 15, 15)).toBeLessThanOrEqual(13 + 1e-6)
    expect(layout.photoRadiusMm).toBeGreaterThan(8)
    const rim = await layoutRim({ template, rimText })
    expect(rim.outerInkMm).toBeLessThanOrEqual(13)
    expect(rim.innerInkMm).toBeGreaterThan(rim.photoRadiusMm)
    expect(rim.photoRadiusMm).toBeLessThanOrEqual(13 - 2.6 * 1.6 + 1e-9)
    expect(layout.photoRadiusMm).toBeCloseTo(rim.photoRadiusMm, 9)
  })

  it('rim text on a non-round piece throws RIM_NOT_SUPPORTED', async () => {
    await expect(
      buildFaceArt({ template: bar(), face: { kind: 'photo', photoKind: 'person', rimText: 'Ahmed' }, traced }),
    ).rejects.toMatchObject({ code: 'RIM_NOT_SUPPORTED' })
  })

  it('passes text-module errors through unchanged', async () => {
    await expect(
      buildFaceArt({ template: circle30(), face: { kind: 'photo', photoKind: 'person', rimText: 'و'.repeat(40) + ' ' + 'ب'.repeat(80) }, traced }),
    ).rejects.toMatchObject({ code: 'RIM_TOO_LONG' })
    await expect(
      buildFaceArt({ template: circle30(), face: { kind: 'text', text: 'Ahmed \u{1F600}', style: 'latin' } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHAR' })
    await expect(
      buildFaceArt({ template: circle30(), face: { kind: 'text', text: 'abcdefghijklmnopqrstuvwxyz'.repeat(4), style: 'latin' } }),
    ).rejects.toMatchObject({ code: 'TEXT_TOO_LONG' })
  })

  it('photo face without traced art throws PHOTO_MISSING', async () => {
    await expect(buildFaceArt({ template: circle30(), face: { kind: 'photo', photoKind: 'person' } })).rejects.toMatchObject({
      code: 'PHOTO_MISSING',
    })
  })
})
