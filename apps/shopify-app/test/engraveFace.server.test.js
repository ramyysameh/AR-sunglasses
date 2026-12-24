import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { buildFaceArt, faceSvg, layoutRim, mapPath, orientForNonzero, pathPoints, portraitArea } from '../app/engraveFace.server.js'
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
  holeDmm: null, // a top-centre hole would sit inside this 8 mm area (HOLE_COLLISION)
  holeOffsetMm: null,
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
const maxDist = (d, cx, cy) => pathPoints(d).reduce((m, [x, y]) => Math.max(m, Math.hypot(x - cx, y - cy)), 0)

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
    const template = circle30({ mirror: true, border: 'double', holeDmm: null })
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

  it('writes one <path> per glyph (and one for photo art), identical in file and preview', async () => {
    // CorelDRAW / laser front-ends fill one combined curve even-odd: overlapping glyphs would go hollow.
    const template = circle30({ mirror: true })
    const text = await buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa', dateLine: '2007' } })
    expect(text.designPaths.length).toBeGreaterThanOrEqual(2)
    expect(text.designD).toBe(text.designPaths.join(''))
    const file = faceSvg({ template, designPaths: text.designPaths, mode: 'file' })
    const preview = faceSvg({ template, designPaths: text.designPaths, mode: 'preview' })
    expect(pathDs(group(file, 'design')[1])).toEqual(text.designPaths)
    expect(pathDs(group(file, 'design')[1])).toEqual(pathDs(group(preview, 'design')[1]))
    // two Latin glyphs: at least two paths
    const two = await buildFaceArt({ template, face: { kind: 'text', text: 'AB', style: 'latin' } })
    expect(two.designPaths.length).toBeGreaterThanOrEqual(2)
    // photo + rim: the art is one path, each rim glyph another
    const photo = await buildFaceArt({ template, face: { kind: 'photo', photoKind: 'person', rimText: 'Ahmed' }, traced })
    expect(photo.designPaths.length).toBeGreaterThanOrEqual(6)
    const pf = faceSvg({ template, designPaths: photo.designPaths, mode: 'file' })
    const pp = faceSvg({ template, designPaths: photo.designPaths, mode: 'preview' })
    expect(group(pf, 'design')[1]).toBe(group(pp, 'design')[1])
  })

  it("the border's drawn extent matches what template validation allows for (BORDER_EXTENT_MM)", async () => {
    const { BORDER_EXTENT_MM } = await import('../app/engraveTemplates.server.js')
    for (const border of ['none', 'ring', 'double']) {
      const svg = faceSvg({ template: circle30({ border, holeDmm: null }), designPaths: [], mode: 'preview' })
      const rings = [...group(svg, 'design')[1].matchAll(/<path\b[^>]*\sd="([^"]*)"[^>]*stroke-width="([\d.]+)"/g)]
      // rightmost ink (the Bézier circles pass exactly through their x-axis points)
      const reach = rings.reduce((m, r) => Math.max(m, Math.max(...pathPoints(r[1]).map(([x]) => x)) - 15 + Number(r[2]) / 2), 13)
      expect(reach - 13).toBeCloseTo(BORDER_EXTENT_MM[border], 3)
    }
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

  it('throws TEXT_TOO_LONG when the date line would come out under 2.2 mm', async () => {
    // A long name on a small bar: the name fits at ≥ 2.2 mm, but the date (60 %) would not.
    const template = bar({ outerWmm: 40, outerHmm: 9, areaWmm: 34, areaHmm: 5 })
    const face = { kind: 'text', text: 'Mohammed Abdelrahman Mostafa', style: 'latin' }
    const plain = await buildFaceArt({ template, face })
    expect(plain.layout.sizeMm).toBeGreaterThanOrEqual(2.2)
    expect(plain.layout.sizeMm * 0.6).toBeLessThan(2.2)
    await expect(buildFaceArt({ template, face: { ...face, dateLine: '26/4/2007' } })).rejects.toMatchObject({ code: 'TEXT_TOO_LONG' })
    // short enough: the date is ≥ 2.2 mm
    const ok = await buildFaceArt({ template: bar(), face: { kind: 'text', text: 'Ahmed', style: 'latin', dateLine: '26/4/2007' } })
    expect(ok.layout.dateSizeMm).toBeGreaterThanOrEqual(2.2)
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

  it('a holed piece puts the rim text at the bottom, clear of the hang hole', async () => {
    const template = circle30() // hole Ø2 at 2.5 mm from the top
    const rimText = 'ومن يتوكل على الله فهو حسبه'
    const rim = await layoutRim({ template, rimText })
    expect(rim.position).toBe('bottom')
    const pts = pathPoints(rim.d)
    expect(pts.reduce((s, p) => s + p[1], 0) / pts.length).toBeGreaterThan(15) // ink centroid below centre
    expect(rim.outerInkMm).toBeLessThanOrEqual(13)
    expect(rim.photoRadiusMm).toBeLessThan(rim.innerInkMm)
    const { designD } = await buildFaceArt({ template, face: { kind: 'photo', photoKind: 'person', rimText }, traced })
    const nearest = pathPoints(designD).reduce((m, [x, y]) => Math.min(m, Math.hypot(x - 15, y - 2.5)), Infinity)
    expect(nearest).toBeGreaterThan(1 + 0.5)
  })

  it('shrinks photo art that would reach the hang hole, with or without rim text', async () => {
    // A filled disc filling its whole bitmap: fitted to the 13 mm circle it would cover the hole.
    const k = 0.5522847498 * 48
    const disc = {
      d: `M 98 50 C 98 ${50 + k} ${50 + k} 98 50 98 C ${50 - k} 98 2 ${50 + k} 2 50 C 2 ${50 - k} ${50 - k} 2 50 2 C ${50 + k} 2 98 ${50 - k} 98 50`,
      viewBox: [0, 0, 100, 100],
    }
    const template = circle30() // hole Ø2, centre 2.5 mm from the top
    const nearHole = (d) => pathPoints(d).reduce((m, [x, y]) => Math.min(m, Math.hypot(x - 15, y - 2.5)), Infinity)
    const plain = await buildFaceArt({ template, face: { kind: 'photo', photoKind: 'logo' }, traced: disc })
    expect(nearHole(plain.designD)).toBeGreaterThan(1 + 0.5)
    expect(plain.layout.photoRadiusMm).toBeGreaterThan(10.9) // shrunk only as far as the hole needs
    const rimmed = await buildFaceArt({ template, face: { kind: 'photo', photoKind: 'logo', rimText: 'Ahmed 2007' }, traced: disc })
    expect(nearHole(rimmed.designD)).toBeGreaterThan(1 + 0.5)
    // Without a hole the same disc still fills the whole circle.
    const free = await buildFaceArt({ template: circle30({ holeDmm: null }), face: { kind: 'photo', photoKind: 'logo' }, traced: disc })
    expect(maxDist(free.designD, 15, 15)).toBeGreaterThan(12.9)
  })

  describe('portraits that fill a round piece', () => {
    // A block across the lower half of the bitmap, touching its inscribed circle.
    const lower = { d: 'M 10 60 L 90 60 L 80 90 L 20 90 Z', viewBox: [0, 0, 100, 100], fillsCircle: true }
    const face = (rimText) => ({ kind: 'photo', photoKind: 'person', rimText })

    it('opens the area below the rim text only when the text is at the top', async () => {
      const top = circle30({ holeDmm: null })
      const rim = await layoutRim({ template: top, rimText: 'Ahmed 2007' })
      const area = portraitArea({ template: top, rim })
      expect(area.inner).toBeCloseTo(rim.photoRadiusMm / 13, 9)
      const lowest = Math.max(...pathPoints(rim.d).map(([, y]) => y))
      expect(area.openBelow * 13 + 15).toBeGreaterThan(lowest)
      expect(area.openBelow).toBeLessThan(0.2)
      const holed = await layoutRim({ template: circle30(), rimText: 'Ahmed 2007' })
      expect(portraitArea({ template: circle30(), rim: holed })).toEqual({ inner: 1, openBelow: 1 })
      expect(portraitArea({ template: top })).toEqual({ inner: 1, openBelow: 1 })
      expect(portraitArea({ template: bar() })).toBeNull()
    })

    it('places the bitmap circle on the whole engraving circle, also under rim text at the top', async () => {
      const template = circle30({ holeDmm: null })
      for (const rimText of [undefined, 'Ahmed 2007']) {
        const { designPaths } = await buildFaceArt({ template, face: face(rimText), traced: lower })
        const xs = pathPoints(designPaths[0]).map(([x]) => x)
        expect(Math.min(...xs)).toBeCloseTo(15 - 13 * 0.8, 2)
        expect(Math.max(...xs)).toBeCloseTo(15 + 13 * 0.8, 2)
      }
    })

    it('stays in the photo circle when the rim text runs along the bottom', async () => {
      const template = circle30()
      const rim = await layoutRim({ template, rimText: 'Ahmed 2007' })
      const { designPaths } = await buildFaceArt({ template, face: face('Ahmed 2007'), traced: lower })
      expect(maxDist(designPaths[0], 15, 15)).toBeLessThanOrEqual(rim.photoRadiusMm + 1e-6)
    })
  })

  it('a piece without a hole keeps the rim text on top', async () => {
    const rim = await layoutRim({ template: circle30({ holeDmm: null }), rimText: 'Ahmed 2007' })
    expect(rim.position).toBe('top')
    const pts = pathPoints(rim.d)
    expect(pts.reduce((s, p) => s + p[1], 0) / pts.length).toBeLessThan(15)
  })

  it('throws HOLE_COLLISION when design ink comes within 0.5 mm of the hole', async () => {
    // Hole Ø3 near the centre, right where the name is laid out.
    const template = circle30({ holeDmm: 3, holeOffsetMm: 13 })
    await expect(buildFaceArt({ template, face: { kind: 'text', text: 'أحمد', style: 'ruqaa' } })).rejects.toMatchObject({
      code: 'HOLE_COLLISION',
    })
    // A hole sitting wholly inside a filled shape (no outline near it) also collides.
    const blob = { d: 'M0 0L100 0L100 100L0 100Z', viewBox: [0, 0, 100, 100] }
    await expect(
      buildFaceArt({ template: circle30({ holeDmm: 1, holeOffsetMm: 15 }), face: { kind: 'photo', photoKind: 'logo' }, traced: blob }),
    ).rejects.toMatchObject({ code: 'HOLE_COLLISION' })
  })

  it('throws HOLE_COLLISION when only the border ring reaches the hole', async () => {
    // Ø20 area, hole Ø2 centred 3.2 mm down: text (inside r 10) clears it, a ring (out to 10.8) does not.
    const template = circle30({ areaWmm: 20, areaHmm: 20, holeDmm: 2, holeOffsetMm: 3.2 })
    const face = { kind: 'text', text: 'أحمد', style: 'ruqaa' }
    await expect(buildFaceArt({ template, face })).resolves.toBeTruthy()
    await expect(buildFaceArt({ template: { ...template, border: 'ring' }, face })).rejects.toMatchObject({ code: 'HOLE_COLLISION' })
    // a ring round a hole that sits well inside it (hole inside the area disc but away from the stroke) is about ink, not the ring
    const inner = circle30({ border: 'ring', holeDmm: 1, holeOffsetMm: 15 })
    await expect(buildFaceArt({ template: inner, face: { kind: 'photo', photoKind: 'logo' }, traced: { d: 'M0 0L10 0L10 10L0 10Z', viewBox: [0, 0, 100, 100] } })).resolves.toBeTruthy()
  })

  it('handles busy traced art (6,000 contours, 30,000 curves) without overflowing the stack', async () => {
    let d = ''
    for (let i = 0; i < 80; i++) {
      for (let j = 0; j < 75; j++) {
        const cx = 10 + i * 10
        const cy = 10 + j * 10
        const p = [0, 1, 2, 3, 4].map((k) => [cx + 3 * Math.cos((k * 2 * Math.PI) / 5), cy + 3 * Math.sin((k * 2 * Math.PI) / 5)])
        d += `M ${p[0][0]} ${p[0][1]} `
        for (let k = 1; k <= 5; k++) {
          const [ax, ay] = p[k - 1]
          const [bx, by] = p[k % 5]
          d += `C ${ax + (bx - ax) / 3} ${ay + (by - ay) / 3}, ${ax + (2 * (bx - ax)) / 3} ${ay + (2 * (by - ay)) / 3}, ${bx} ${by} `
        }
      }
    }
    expect((d.match(/C/g) ?? []).length).toBe(30000)
    const busy = { d, viewBox: [0, 0, 810, 760] }
    const { designD } = await buildFaceArt({ template: circle30({ holeDmm: null }), face: { kind: 'photo', photoKind: 'logo' }, traced: busy })
    expect(maxDist(designD, 15, 15)).toBeLessThanOrEqual(13 + 1e-3) // output coordinates are rounded to 0.001 mm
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
