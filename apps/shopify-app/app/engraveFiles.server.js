import { PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFString, StandardFonts, rgb } from 'pdf-lib'
import { tagged } from './errors.server.js'
import { GUIDE_LAYER_NAME, mapPath, quadsToCubics } from './engraveFace.server.js'

/**
 * Custom engraving production files: the face SVGs from engraveFace as
 * real-size PDFs (1 mm = 72/25.4 pt) for the laser workshop.
 *
 * The guide (piece outline, hang hole, FRONT/BACK labels) is a real optional
 * content group named "GUIDE - do not engrave": /OCProperties in the catalog,
 * the OCG in the page's /Properties, and the guide drawn inside
 * /OC /<name> BDC … EMC, so CorelDRAW and Acrobat show it as its own layer
 * that can be hidden or locked. pdf-lib has no optional-content API; this uses
 * its low-level objects.
 */

const PT_PER_MM = 72 / 25.4
const GAP_MM = 10 // between front and back on the two-face sheet
const LABEL_STRIP_MM = 6 // below the pieces, for the FRONT / BACK labels
const LABEL_SIZE_MM = 3
const OC_PROP = 'OCGuide'

/* ------------------------------------------------------------- SVG parsing */

const attr = (s, name) => s.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1]

function parseMatrix(tf) {
  if (!tf) return null
  const m = tf.match(/^\s*matrix\(([^)]*)\)\s*$/)
  const v = m?.[1].trim().split(/[\s,]+/).map(Number)
  if (!v || v.length !== 6 || v.some((x) => !Number.isFinite(x))) throw tagged('BAD_SVG', `unsupported transform: ${tf}`)
  return v
}

function parseColor(c) {
  if (!c || c === 'none') return undefined
  let h = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (!h) throw tagged('BAD_SVG', `unsupported colour: ${c}`)
  if (h.length === 3) h = [...h].map((x) => x + x).join('')
  return rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255)
}

/**
 * Read a face SVG made by engraveFace.faceSvg (not arbitrary SVG): its mm
 * viewBox and the paths of its `design` and `guide` groups, with group
 * transforms applied to the coordinates and paint inherited from the group.
 * Each <path> stays its own PDF path (one fill per glyph: see engraveFace).
 */
function parseFaceSvg(svg) {
  const root = String(svg ?? '').match(/<svg\b[^>]*>/)?.[0] ?? ''
  const vb = attr(root, 'viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (!vb || vb.length !== 4 || vb[0] !== 0 || vb[1] !== 0 || !(vb[2] > 0 && vb[3] > 0)) {
    throw tagged('BAD_SVG', 'not an engraving face SVG (no mm viewBox)')
  }
  const groups = {}
  for (const m of svg.matchAll(/<g\b([^>]*)>([\s\S]*?)<\/g>/g)) {
    const id = attr(m[1], 'id')
    if (id !== 'design' && id !== 'guide') continue
    const mx = parseMatrix(attr(m[1], 'transform'))
    const map = mx ? (x, y) => [mx[0] * x + mx[2] * y + mx[4], mx[1] * x + mx[3] * y + mx[5]] : null
    const inherit = { fill: attr(m[1], 'fill'), stroke: attr(m[1], 'stroke'), width: attr(m[1], 'stroke-width') }
    groups[id] = [...m[2].matchAll(/<path\b([^>]*?)\/?>/g)].map((p) => {
      const d = attr(p[1], 'd') ?? ''
      return {
        // Quadratics as exact cubics: pdf-lib would draw Q as a bent `v` curve.
        d: quadsToCubics(map ? mapPath(d, map) : d),
        fill: parseColor(attr(p[1], 'fill') ?? inherit.fill),
        stroke: parseColor(attr(p[1], 'stroke') ?? inherit.stroke),
        width: Number(attr(p[1], 'stroke-width') ?? inherit.width ?? 0.1),
      }
    })
  }
  if (!groups.design) throw tagged('BAD_SVG', 'not an engraving face SVG (no design group)')
  return { w: vb[2], h: vb[3], design: groups.design, guide: groups.guide ?? null }
}

/* ------------------------------------------------------------ PDF building */

// One optional content group for the whole document, registered in the catalog.
// Shown on screen but never printed: printing the PDF straight to a laser driver
// (which may cut red hairlines) skips the guide. /Usage states the intent; the
// /AS entry makes viewers apply it on the Print event.
function guideLayer(doc) {
  const ctx = doc.context
  const ocg = ctx.register(
    ctx.obj({
      Type: 'OCG',
      Name: PDFString.of(GUIDE_LAYER_NAME),
      Usage: { Print: { PrintState: 'OFF' }, View: { ViewState: 'ON' } },
    }),
  )
  doc.catalog.set(
    PDFName.of('OCProperties'),
    ctx.obj({
      OCGs: [ocg],
      D: {
        Name: PDFString.of('Layers'),
        Order: [ocg],
        ON: [ocg],
        OFF: [],
        AS: [{ Event: 'Print', OCGs: [ocg], Category: ['Print'] }],
      },
    }),
  )
  return ocg
}

function attachLayer(doc, page, ocg) {
  const { Resources } = page.node.normalizedEntries()
  Resources.set(PDFName.of('Properties'), doc.context.obj({ [OC_PROP]: ocg }))
}

// Draw paths given in sheet mm (y down, origin top-left) onto the page.
function drawPaths(page, paths, ox, sheetHmm) {
  for (const p of paths) {
    if (!p.d || (!p.fill && !p.stroke)) continue
    page.drawSvgPath(p.d, {
      x: ox * PT_PER_MM,
      y: sheetHmm * PT_PER_MM,
      scale: PT_PER_MM, // line widths are scaled too, so they stay in mm
      color: p.fill,
      borderColor: p.stroke,
      borderWidth: p.stroke ? p.width : undefined,
    })
  }
}

const beginGuide = () => PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of(OC_PROP)])
const endGuide = () => PDFOperator.of(PDFOperatorNames.EndMarkedContent)

async function buildPdf(faces, { labels }) {
  const sheetW = faces.reduce((s, f, i) => s + f.w + (i ? GAP_MM : 0), 0)
  const piecesH = Math.max(...faces.map((f) => f.h))
  const sheetH = piecesH + (labels ? LABEL_STRIP_MM : 0)
  const doc = await PDFDocument.create()
  doc.setTitle('Engraving')
  doc.setProducer('AR Try-on engraving')
  const page = doc.addPage([sheetW * PT_PER_MM, sheetH * PT_PER_MM])
  const hasGuide = labels || faces.some((f) => f.guide?.length)
  const ocg = hasGuide ? guideLayer(doc) : null
  if (ocg) attachLayer(doc, page, ocg)
  const font = labels ? await doc.embedFont(StandardFonts.Helvetica) : null

  let ox = 0
  for (const [i, f] of faces.entries()) {
    drawPaths(page, f.design, ox, sheetH)
    const label = labels?.[i]
    if (f.guide?.length || label) {
      page.pushOperators(beginGuide())
      if (f.guide) drawPaths(page, f.guide, ox, sheetH)
      if (label) {
        const size = LABEL_SIZE_MM * PT_PER_MM
        page.drawText(label, {
          x: (ox + f.w / 2) * PT_PER_MM - font.widthOfTextAtSize(label, size) / 2,
          y: ((LABEL_STRIP_MM - LABEL_SIZE_MM) / 2) * PT_PER_MM,
          size,
          font,
          color: rgb(1, 0, 0),
        })
      }
      page.pushOperators(endGuide())
    }
    ox += f.w + GAP_MM
  }
  // No object streams: keeps the layer name readable to simple tools and diffs.
  return Buffer.from(await doc.save({ useObjectStreams: false }))
}

/* ------------------------------------------------------------- public API */

/** A face SVG (engraveFace.faceSvg, mode 'file') as a real-size one-page PDF. */
export async function svgToPdf(svg) {
  return buildPdf([parseFaceSvg(svg)], { labels: null })
}

/** Front and back on one page: front left, back right, 10 mm apart, labelled on the guide layer. */
export async function twoFacePdf({ frontSvg, backSvg }) {
  return buildPdf([parseFaceSvg(frontSvg), parseFaceSvg(backSvg)], { labels: ['FRONT', 'BACK'] })
}
