import { describe, it, expect } from 'vitest'
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, decodePDFRawStream } from 'pdf-lib'
import { buildFaceArt, faceSvg } from '../app/engraveFace.server.js'
import { svgToPdf, twoFacePdf } from '../app/engraveFiles.server.js'

const PT = 72 / 25.4

const circle30 = (over = {}) => ({
  shape: 'circle',
  outerWmm: 30,
  outerHmm: 30,
  areaWmm: 20, // clear of the hole with its ring (template validation's rule)
  areaHmm: 20,
  holeDmm: 2,
  holeOffsetMm: 2.5,
  border: 'ring',
  includeOutline: true,
  mirror: false,
  hairlineMm: 0.1,
  rimFontMm: 2.6,
  ...over,
})

async function fileSvg(template, face = { kind: 'text', text: 'أحمد', style: 'ruqaa' }) {
  const { designPaths } = await buildFaceArt({ template, face })
  return faceSvg({ template, designPaths, mode: 'file' })
}

async function pageContent(pdf) {
  const doc = await PDFDocument.load(pdf)
  const page = doc.getPage(0)
  const contents = page.node.Contents()
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents]
  const text = streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')).join('\n')
  return { doc, page, text }
}

describe('svgToPdf', () => {
  it('is real size (30 mm = 85.04 pt) and names the guide layer', async () => {
    const pdf = await svgToPdf(await fileSvg(circle30()))
    expect(Buffer.isBuffer(pdf)).toBe(true)
    const { doc, page, text } = await pageContent(pdf)
    const { width, height } = page.getSize()
    expect(width).toBeCloseTo(85.04, 1)
    expect(height).toBeCloseTo(85.04, 1)
    expect(pdf.toString('latin1')).toContain('GUIDE - do not engrave')

    // A real optional content group: catalog /OCProperties lists it, the page
    // resources name it, and the guide is drawn inside /OC … BDC … EMC.
    const ocProps = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict)
    const ocgs = ocProps.lookup(PDFName.of('OCGs'), PDFArray)
    expect(ocgs.size()).toBe(1)
    const ocgRef = ocgs.get(0)
    expect(ocgRef).toBeInstanceOf(PDFRef)
    const ocg = doc.context.lookup(ocgRef, PDFDict)
    expect(ocg.get(PDFName.of('Type'))).toBe(PDFName.of('OCG'))
    expect(ocg.get(PDFName.of('Name')).decodeText()).toBe('GUIDE - do not engrave')
    // Visible on screen, never printed (so a print to the laser driver skips it).
    const usage = ocg.lookup(PDFName.of('Usage'), PDFDict)
    expect(usage.lookup(PDFName.of('Print'), PDFDict).get(PDFName.of('PrintState'))).toBe(PDFName.of('OFF'))
    expect(usage.lookup(PDFName.of('View'), PDFDict).get(PDFName.of('ViewState'))).toBe(PDFName.of('ON'))
    const D = ocProps.lookup(PDFName.of('D'), PDFDict)
    expect(D.lookup(PDFName.of('ON'), PDFArray).asArray()).toContain(ocgRef)
    const as = D.lookup(PDFName.of('AS'), PDFArray)
    expect(as.size()).toBe(1)
    const printAs = as.lookup(0, PDFDict)
    expect(printAs.get(PDFName.of('Event'))).toBe(PDFName.of('Print'))
    expect(printAs.lookup(PDFName.of('OCGs'), PDFArray).asArray()).toEqual([ocgRef])
    expect(printAs.lookup(PDFName.of('Category'), PDFArray).asArray()).toEqual([PDFName.of('Print')])
    const props = page.node.Resources().lookup(PDFName.of('Properties'), PDFDict)
    const [[propName, propRef]] = props.entries()
    expect(propRef).toBe(ocgRef)
    const bdc = text.indexOf(`/OC ${propName.asString()} BDC`)
    expect(bdc).toBeGreaterThan(-1)
    const emc = text.indexOf('EMC', bdc)
    expect(emc).toBeGreaterThan(bdc)
    expect(text.slice(bdc, emc)).toContain('1 0 0 RG')
    // Design is filled black outside the marked section.
    expect(text.slice(0, bdc)).toContain('0 0 0 rg')
  })

  it('has no guide layer when the outline is off', async () => {
    const pdf = await svgToPdf(await fileSvg(circle30({ includeOutline: false })))
    const { doc, text } = await pageContent(pdf)
    expect(doc.catalog.get(PDFName.of('OCProperties'))).toBeUndefined()
    expect(text).not.toContain('BDC')
    expect(pdf.toString('latin1')).not.toContain('GUIDE - do not engrave')
  })

  it('applies the mirror transform of a mirrored file SVG', async () => {
    const plain = await pageContent(await svgToPdf(await fileSvg(circle30({ border: 'none', includeOutline: false }))))
    const mirrored = await pageContent(await svgToPdf(await fileSvg(circle30({ border: 'none', includeOutline: false, mirror: true }))))
    expect(mirrored.text).not.toBe(plain.text)
  })

  it('draws quadratic curves exactly (as cubics), not as pdf-lib’s `v` approximation', async () => {
    // pdf-lib turns SVG Q into `v`, whose first control point is the current point: the
    // curve's middle comes out wrong. Q (0,0)(10,20)(20,0) is the cubic (6.667,13.333)(13.333,13.333).
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">' +
      '<g id="design" fill="#000" fill-rule="nonzero" stroke="none"><path d="M0 0Q10 20 20 0Z"/></g></svg>'
    const { text } = await pageContent(await svgToPdf(svg))
    expect(text).not.toMatch(/(^|\s)v(\s|$)/)
    expect(text).toMatch(/6\.66\d*\s+13\.33\d*\s+13\.33\d*\s+13\.33\d*\s+20\s+0\s+c/)
    // the glyph outlines of a real text face keep working
    const { text: real } = await pageContent(await svgToPdf(await fileSvg(circle30(), { kind: 'text', text: 'أحمد', style: 'naskh' })))
    expect(real).not.toMatch(/(^|\s)v(\s|$)/)
  })

  it('writes each glyph as its own filled path', async () => {
    const svg = await fileSvg(circle30({ border: 'none' }), { kind: 'text', text: 'AB', style: 'latin' })
    const { text } = await pageContent(await svgToPdf(svg))
    // one fill operator per glyph (the guide is stroked)
    expect(text.match(/(^|\s)f(\s|$)/gm)?.length).toBeGreaterThanOrEqual(2)
  })

  it('rejects SVG it did not make', async () => {
    await expect(svgToPdf('<svg xmlns="http://www.w3.org/2000/svg"/>')).rejects.toMatchObject({ code: 'BAD_SVG' })
  })
})

describe('twoFacePdf', () => {
  it('puts front and back side by side with a 10 mm gap, labelled on the guide layer', async () => {
    const frontSvg = await fileSvg(circle30())
    const backSvg = await fileSvg(circle30(), { kind: 'text', text: 'Luly', style: 'latin' })
    const pdf = await twoFacePdf({ frontSvg, backSvg })
    const { page, text } = await pageContent(pdf)
    expect(page.getSize().width).toBeCloseTo((30 + 10 + 30) * PT, 1)
    expect(page.getSize().height).toBeGreaterThanOrEqual(30 * PT - 0.1)
    // Both labels (hex-encoded by pdf-lib) sit inside guide-layer sections.
    const sections = [...text.matchAll(/BDC([\s\S]*?)EMC/g)].map((m) => m[1]).join('\n')
    expect(sections).toContain('<46524F4E54>') // FRONT
    expect(sections).toContain('<4241434B>') // BACK
    expect(pdf.toString('latin1')).toContain('GUIDE - do not engrave')
  })
})
