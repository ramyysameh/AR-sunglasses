import { tagged } from './errors.server.js'
import { layoutTextBlock, layoutRimText, splitTwoLines } from './engraveText.server.js'

/**
 * Custom engraving: one face of a piece (round medallion, bar tag, plate) as
 * vector art in real millimetres, and the SVG that carries it.
 *
 * Coordinates: mm, y down, origin at the top-left of the piece outline. The
 * engraving area is centred in the piece (templates describe it only by size;
 * the merchant sizes it to clear the hang hole).
 *
 * Every design path is filled black with the nonzero rule (what overlapping
 * TrueType glyphs need; traced photo art is reoriented to match, see
 * orientForNonzero; the PDF's `f` operator is nonzero too). Each glyph and the
 * photo art are written as separate <path>s: CorelDRAW and common laser
 * front-ends fill a combined curve even-odd, which would hollow the overlaps at
 * Arabic joins, but separate paths only ever add up. The preview SVG and the
 * workshop file SVG carry byte-identical design paths; only the guide layer
 * (piece outline + hang hole) and the mirror transform differ, so what the
 * shopper approved is what the laser engraves.
 */

export const GUIDE_LAYER_NAME = 'GUIDE - do not engrave'
const DESIGN_LAYER_NAME = 'ENGRAVE'

const TEXT_MAX_MM = 12 // largest text size (mm per em), as layoutTextBlock's default
const TEXT_MIN_MM = 2.2 // smallest size that still engraves legibly, as layoutTextBlock's default
const DATE_RATIO = 0.6 // date line size relative to the main text
const LINE_GAP_EM = 0.25 // ink-to-ink gap between the main text and the date line, as engraveText
const UNIT_MM = 10 // text is laid out at 10 mm/em, then scaled (keeps 0.001 mm rounding negligible)

const RIM_BASELINE_EM = 0.9 // brief: rim baseline at areaWmm/2 - rimFontMm*0.9 (starting point)
const RIM_INNER_EM = 1.6 // brief: photo circle radius areaWmm/2 - rimFontMm*1.6 (upper bound)
const RIM_EDGE_MARGIN_MM = 0.1 // rim ink keeps this far inside the engraving circle
const RIM_PHOTO_GAP_MM = 0.4 // clear space between the lowest rim ink and the photo circle
const DEFAULT_RIM_STYLE = 'naskh' // Amiri covers Arabic, Latin and both digit sets

const BORDER_STROKE_MM = 0.4
const BORDER_OFFSET_MM = 0.6 // ring centre-line sits this far outside the engraving area
const BORDER_PITCH_MM = 0.8 // double border: second ring this much further out (0.4 mm clear gap)

const SHAPES = new Set(['circle', 'bar', 'plate'])
const BORDERS = new Set(['none', 'ring', 'double'])

/* ------------------------------------------------------------ path helpers */

export const num = (v) => {
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

const ARITY = { M: 2, L: 2, Q: 4, C: 6, Z: 0 }

/**
 * Walk an absolute-command path (M, L, Q, C, Z — what HarfBuzz outlines,
 * potrace and this module produce), expanding implicit repeats. Calls
 * seg(cmd, points) per segment, points as [x, y] pairs.
 */
function walkPath(d, seg) {
  const tokens = String(d ?? '').match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? []
  let cmd = null
  let k = 0
  while (k < tokens.length) {
    const t = tokens[k]
    if (/[A-Za-z]/.test(t)) {
      if (!Object.hasOwn(ARITY, t)) throw tagged('BAD_PATH', `unsupported path command: ${t}`)
      cmd = t
      k++
      if (cmd === 'Z') {
        seg('Z', [])
        cmd = null
      }
      continue
    }
    if (!cmd) throw tagged('BAD_PATH', 'path data before a command')
    const n = ARITY[cmd]
    const vals = tokens.slice(k, k + n).map(Number)
    if (vals.length < n || vals.some((v) => !Number.isFinite(v))) throw tagged('BAD_PATH', 'truncated path data')
    const pts = []
    for (let j = 0; j < n; j += 2) pts.push([vals[j], vals[j + 1]])
    seg(cmd, pts)
    k += n
    if (cmd === 'M') cmd = 'L' // implicit pairs after a moveto are linetos
  }
}

/** Map every point of a path through fn(x, y) → [x, y]; output has one command letter per segment. */
export function mapPath(d, fn) {
  let out = ''
  walkPath(d, (cmd, pts) => {
    out += cmd + pts.map(([x, y]) => fn(x, y).map(num).join(' ')).join(' ')
  })
  return out
}

/**
 * The same path with every quadratic segment written as the identical cubic
 * (control points 2/3 of the way to the quadratic's). pdf-lib's drawSvgPath
 * turns Q into PDF `v`, whose first control point is the current point, which
 * bends the curve: TrueType glyphs are all quadratics.
 */
export function quadsToCubics(d) {
  let out = ''
  let cur = [0, 0]
  let start = [0, 0]
  const pt = ([x, y]) => `${num(x)} ${num(y)}`
  walkPath(d, (cmd, p) => {
    if (cmd === 'Q') {
      const [c, e] = p
      const c1 = [cur[0] + (2 / 3) * (c[0] - cur[0]), cur[1] + (2 / 3) * (c[1] - cur[1])]
      const c2 = [e[0] + (2 / 3) * (c[0] - e[0]), e[1] + (2 / 3) * (c[1] - e[1])]
      out += `C${pt(c1)} ${pt(c2)} ${pt(e)}`
    } else {
      out += cmd + p.map(pt).join(' ')
    }
    if (cmd === 'M') cur = start = p[0]
    else if (cmd === 'Z') cur = start
    else cur = p[p.length - 1]
  })
  return out
}

/** Points on the drawn outline: segment ends plus 8 samples per curve (curves, not their control points). */
export function pathPoints(d) {
  const out = []
  let cur = [0, 0]
  let start = [0, 0]
  walkPath(d, (cmd, p) => {
    if (cmd === 'M') {
      cur = start = p[0]
      out.push(cur)
    } else if (cmd === 'L') {
      cur = p[0]
      out.push(cur)
    } else if (cmd === 'Z') {
      cur = start
    } else {
      const [a, b, c] = cmd === 'Q' ? [cur, p[0], p[1]] : [cur, p[0], p[1], p[2]]
      for (let i = 1; i <= 8; i++) {
        const t = i / 8
        const u = 1 - t
        if (cmd === 'Q') {
          out.push([u * u * a[0] + 2 * u * t * b[0] + t * t * c[0], u * u * a[1] + 2 * u * t * b[1] + t * t * c[1]])
        } else {
          const e = p[2]
          out.push([
            u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * e[0],
            u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * e[1],
          ])
        }
      }
      cur = p[p.length - 1]
    }
  })
  return out
}

function splitSubpaths(d) {
  const subs = []
  let cur = null
  walkPath(d, (cmd, pts) => {
    if (cmd === 'M') subs.push((cur = { start: pts[0], segs: [], closed: false }))
    else if (!cur) throw tagged('BAD_PATH', 'path data before a moveto')
    else if (cmd === 'Z') cur.closed = true
    else cur.segs.push({ cmd, pts })
  })
  return subs
}

const subpathString = (s) =>
  `M${num(s.start[0])} ${num(s.start[1])}` +
  s.segs.map((g) => g.cmd + g.pts.map(([x, y]) => `${num(x)} ${num(y)}`).join(' ')).join('') +
  (s.closed ? 'Z' : '')

function reverseSubpath(s) {
  const ends = [s.start, ...s.segs.map((g) => g.pts[g.pts.length - 1])]
  const segs = []
  for (let k = s.segs.length - 1; k >= 0; k--) {
    const { cmd, pts } = s.segs[k]
    const to = ends[k]
    if (cmd === 'L') segs.push({ cmd, pts: [to] })
    else if (cmd === 'Q') segs.push({ cmd, pts: [pts[0], to] })
    else segs.push({ cmd, pts: [pts[1], pts[0], to] })
  }
  return { start: ends[ends.length - 1], segs, closed: s.closed }
}

function insidePolygon([px, py], poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Potrace's outlines are meant to be filled even-odd (node-potrace writes
 * fill-rule="evenodd"), but every contour runs the same way, so under the
 * nonzero rule — which text needs, because joined Arabic glyphs overlap — the
 * holes in the art fill in. Contours from a traced bitmap never cross, so
 * turning each one to alternate with its nesting depth (outer +, hole −,
 * island +, …) makes nonzero and even-odd draw the same thing.
 */
export function orientForNonzero(d) {
  const subs = splitSubpaths(d).map((s) => {
    const poly = pathPoints(subpathString(s))
    let area = 0
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]
    const b = boxOf(poly)
    return { s, poly, area, box: [b.minX, b.minY, b.maxX, b.maxY] }
  })
  return subs
    .map((a, i) => {
      if (a.poly.length < 3) return subpathString(a.s)
      // A point on this contour's first edge; contours don't touch, so it is inside or outside each other contour.
      const p = [(a.poly[0][0] + a.poly[1][0]) / 2, (a.poly[0][1] + a.poly[1][1]) / 2]
      let depth = 0
      for (const [j, b] of subs.entries()) {
        if (j === i || b.poly.length < 3) continue
        if (p[0] < b.box[0] || p[0] > b.box[2] || p[1] < b.box[1] || p[1] > b.box[3]) continue
        if (insidePolygon(p, b.poly)) depth++
      }
      const wantPositive = depth % 2 === 0
      return (a.area > 0) === wantPositive ? subpathString(a.s) : subpathString(reverseSubpath(a.s))
    })
    .join('')
}

// Min/max by loop: spreading a busy trace's points into Math.min/max overflows the call stack.
function boxOf(pts) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of pts) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return { minX, minY, maxX, maxY }
}

function bbox(d) {
  const pts = pathPoints(d)
  return pts.length ? boxOf(pts) : null
}

function radialExtent(d, cx, cy) {
  let min = Infinity
  let max = 0
  for (const [x, y] of pathPoints(d)) {
    const r = Math.hypot(x - cx, y - cy)
    if (r < min) min = r
    if (r > max) max = r
  }
  return { min, max }
}

// Circle as four cubic Béziers (absolute commands only, so mapPath and pdf-lib both take it).
function circlePath(cx, cy, r) {
  const k = 0.5522847498 * r
  return (
    `M${num(cx + r)} ${num(cy)}` +
    `C${num(cx + r)} ${num(cy + k)} ${num(cx + k)} ${num(cy + r)} ${num(cx)} ${num(cy + r)}` +
    `C${num(cx - k)} ${num(cy + r)} ${num(cx - r)} ${num(cy + k)} ${num(cx - r)} ${num(cy)}` +
    `C${num(cx - r)} ${num(cy - k)} ${num(cx - k)} ${num(cy - r)} ${num(cx)} ${num(cy - r)}` +
    `C${num(cx + k)} ${num(cy - r)} ${num(cx + r)} ${num(cy - k)} ${num(cx + r)} ${num(cy)}Z`
  )
}

const rectPath = (x, y, w, h) =>
  `M${num(x)} ${num(y)}L${num(x + w)} ${num(y)}L${num(x + w)} ${num(y + h)}L${num(x)} ${num(y + h)}Z`

/* --------------------------------------------------------------- geometry */

function geometry(t) {
  if (!t || !SHAPES.has(t.shape)) throw tagged('BAD_TEMPLATE', `unknown engrave shape: ${t?.shape}`)
  for (const k of ['outerWmm', 'outerHmm', 'areaWmm', 'areaHmm']) {
    if (!(Number.isFinite(t[k]) && t[k] > 0)) throw tagged('BAD_TEMPLATE', `bad template ${k}: ${t[k]}`)
  }
  const cx = t.outerWmm / 2
  const cy = t.outerHmm / 2
  return {
    round: t.shape === 'circle',
    cx,
    cy,
    aw: t.areaWmm,
    ah: t.areaHmm,
    r: t.areaWmm / 2, // engraving circle on round pieces
  }
}

/* ------------------------------------------------------------------- text */

const mapAll = (paths, fn) => paths.map((d) => mapPath(d, fn))

// Shape lines (and an optional 60 % date line) at UNIT_MM per em, stacked and
// moved so the ink box starts at (0, 0). Returns { paths, w, h } in unit mm,
// one path per glyph.
async function unitBlock(lines, style, dateLine) {
  const BIG = 1e5
  const main = await layoutTextBlock({ lines, style, areaWmm: BIG, areaHmm: BIG, maxSizeMm: UNIT_MM, minSizeMm: 0 })
  const mb = bbox(main.d)
  if (!mb) return null
  let paths = mapAll(main.paths, (x, y) => [x - mb.minX, y - mb.minY])
  let w = mb.maxX - mb.minX
  let h = mb.maxY - mb.minY
  if (dateLine) {
    const date = await layoutTextBlock({
      lines: [dateLine],
      style,
      areaWmm: BIG,
      areaHmm: BIG,
      maxSizeMm: UNIT_MM * DATE_RATIO,
      minSizeMm: 0,
    })
    const db = bbox(date.d)
    if (db) {
      const dw = db.maxX - db.minX
      const top = h + LINE_GAP_EM * UNIT_MM
      const W = Math.max(w, dw)
      paths = mapAll(paths, (x, y) => [x + (W - w) / 2, y])
      paths.push(...mapAll(date.paths, (x, y) => [x - db.minX + (W - dw) / 2, y - db.minY + top]))
      w = W
      h = top + (db.maxY - db.minY)
    }
  }
  return { paths, w, h }
}

// Largest box of the block's aspect ratio that fits the engraving area: a
// rectangle inscribed in the circle on round pieces (its corners on the circle,
// so no ink leaves it), the area itself otherwise.
function textRegion(g, w, h) {
  if (!g.round) return { rw: g.aw, rh: g.ah }
  const a = w / h
  const s = Math.sqrt(1 + a * a)
  return { rw: (2 * g.r * a) / s, rh: (2 * g.r) / s }
}

async function textArt(g, face) {
  const text = String(face.text ?? '').trim()
  if (!text) throw tagged('TEXT_EMPTY', 'engraving text is empty')
  const dateLine = String(face.dateLine ?? '').trim()
  const style = face.style
  const candidates = text.includes('\n')
    ? [text.split('\n').map((l) => l.trim()).filter(Boolean)]
    : [[text], splitTwoLines(text)].filter((c, i) => i === 0 || c.length === 2)

  let best = null
  for (const lines of candidates) {
    const u = await unitBlock(lines, style, dateLine)
    if (!u) continue
    const { rw, rh } = textRegion(g, u.w, u.h)
    const scale = Math.min(TEXT_MAX_MM / UNIT_MM, rw / u.w, rh / u.h)
    if (!best || scale > best.scale) best = { u, scale }
  }
  if (!best) throw tagged('TEXT_EMPTY', 'engraving text has no visible characters')
  const sizeMm = best.scale * UNIT_MM
  if (sizeMm < TEXT_MIN_MM) throw tagged('TEXT_TOO_LONG', 'engraving text does not fit the area')
  // The date line is engraved at 60 % of the name: it has to clear the minimum too.
  if (dateLine && sizeMm * DATE_RATIO < TEXT_MIN_MM - 1e-9) {
    throw tagged('TEXT_TOO_LONG', 'the date line would be engraved too small to read')
  }

  const { u, scale } = best
  const left = g.cx - (u.w * scale) / 2
  const top = g.cy - (u.h * scale) / 2
  const designPaths = mapAll(u.paths, (x, y) => [left + x * scale, top + y * scale])
  return {
    designPaths,
    layout: { sizeMm, dateSizeMm: dateLine ? sizeMm * DATE_RATIO : undefined },
  }
}

/* ------------------------------------------------------------------ photo */

/**
 * Rim text around a round piece, plus the radius left for the photo.
 *
 * A piece with a hang hole (at 12 o'clock) gets its rim text at the bottom,
 * coin style, so the hole is never cut through the words; otherwise it runs
 * over the top. Top: the baseline starts at the brief's r - 0.9·font (ink
 * outside it). Bottom: the baseline starts on the engraving circle (ink inside
 * it, only descenders outside). Either way the measured ink is then pulled
 * inward until it stays inside the circle (tall marks, Ruqaa swashes,
 * descenders), and the photo circle is the brief's r - 1.6·font, or smaller if
 * the rim ink reaches further in.
 */
export async function layoutRim({ template, rimText, rimStyle }) {
  const g = geometry(template)
  if (!g.round) throw tagged('RIM_NOT_SUPPORTED', 'rim text needs a round piece')
  const f = template.rimFontMm
  if (!(Number.isFinite(f) && f > 0)) throw tagged('BAD_TEMPLATE', `bad template rimFontMm: ${f}`)
  const style = rimStyle || DEFAULT_RIM_STYLE
  const position = template.holeDmm > 0 ? 'bottom' : 'top'
  const limit = g.r - RIM_EDGE_MARGIN_MM
  let baseline = position === 'top' ? g.r - f * RIM_BASELINE_EM : limit
  let lay
  let ext
  for (let i = 0; i < 4; i++) {
    lay = await layoutRimText({ text: rimText, style, radiusMm: baseline, sizeMm: f, position })
    ext = radialExtent(lay.d, 0, 0)
    if (ext.max <= limit + 1e-6) break
    baseline -= ext.max - limit + 1e-4
  }
  if (ext.max > limit + 1e-3) throw tagged('BAD_TEMPLATE', 'rim text cannot fit inside the engraving area')
  const photoRadiusMm = Math.min(g.r - f * RIM_INNER_EM, ext.min - RIM_PHOTO_GAP_MM)
  if (!(photoRadiusMm > 0)) throw tagged('BAD_TEMPLATE', 'rim font is too large for this piece')
  const paths = mapAll(lay.paths, (x, y) => [g.cx + x, g.cy + y])
  return {
    d: paths.join(''),
    paths,
    position,
    baselineMm: baseline,
    outerInkMm: ext.max,
    innerInkMm: ext.min,
    photoRadiusMm,
  }
}

/**
 * Where a portrait may go on a round piece, for portraitBitmap: circle radius
 * = 1, y down from its centre. Under rim text at the top the head stays in the
 * photo circle, but the body runs down to the edge of the piece below the
 * lowest rim ink. Null on other shapes. `rim`: layoutRim's result, if any.
 */
export function portraitArea({ template, rim }) {
  const g = geometry(template)
  if (!g.round) return null
  if (rim?.position !== 'top') return { inner: 1, openBelow: 1 }
  const lowest = pathPoints(rim.d).reduce((m, [, y]) => Math.max(m, y), -Infinity)
  return { inner: rim.photoRadiusMm / g.r, openBelow: (lowest + RIM_PHOTO_GAP_MM - g.cy) / g.r }
}

// Fit the traced art, centred on its square bitmap, so its drawn outline just
// meets the circle of radius `radius` (round) or the area rectangle. Art made
// for the whole circle (`fillsCircle`) is placed by its bitmap instead. Returns
// place(k): the art at k times that fit (k ≤ 1), so it can be shrunk cheaply.
function fitArt(g, traced, radius) {
  const vb = traced.viewBox
  if (!Array.isArray(vb) || vb.length !== 4 || !(vb[2] > 0 && vb[3] > 0)) throw tagged('BAD_PATH', 'traced art has no viewBox')
  const vcx = vb[0] + vb[2] / 2
  const vcy = vb[1] + vb[3] / 2
  const pts = pathPoints(traced.d)
  if (!pts.length) throw tagged('EMPTY_LINE_ART', 'traced art has no paths')
  let far = 0
  let fx = 0
  let fy = 0
  for (const [x, y] of pts) {
    far = Math.max(far, Math.hypot(x - vcx, y - vcy))
    fx = Math.max(fx, Math.abs(x - vcx))
    fy = Math.max(fy, Math.abs(y - vcy))
  }
  if (traced.fillsCircle) far = Math.max(far, vb[2] / 2)
  const s = g.round ? radius / far : Math.min(g.aw / 2 / fx, g.ah / 2 / fy)
  if (!Number.isFinite(s) || s <= 0) throw tagged('EMPTY_LINE_ART', 'traced art has no extent')
  const oriented = orientForNonzero(traced.d)
  return (k) => mapPath(oriented, (x, y) => [g.cx + (x - vcx) * s * k, g.cy + (y - vcy) * s * k])
}

/**
 * Photo art that would reach the hang hole is shrunk (about the centre) only as
 * far as the hole needs: the largest scale k ≤ 1 with no ink within 0.5 mm of
 * the hole, found by bisection. On round pieces the start of the search is a
 * scale known to be clear (all ink inside the circle that stops 0.5 mm short of
 * the hole); if no clear scale exists the full-size art is kept and
 * buildFaceArt's hole check reports HOLE_COLLISION.
 */
function clearOfHole(template, g, place, radius) {
  const full = place(1)
  if (!hasHole(template) || !holeCollides(template, g, full)) return { d: full, k: 1 }
  let lo = 0
  if (g.round) {
    const gap = Math.abs(g.cy - template.holeOffsetMm) - template.holeDmm / 2 - HOLE_CLEARANCE_MM - 0.01
    lo = Math.max(0, Math.min(1, gap / radius))
  }
  if (!(lo > 0) || holeCollides(template, g, place(lo))) return { d: full, k: 1 }
  let hi = 1
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2
    if (holeCollides(template, g, place(mid))) hi = mid
    else lo = mid
  }
  return { d: place(lo), k: lo }
}

async function photoArt(g, template, face, traced) {
  const rimText = String(face.rimText ?? '').trim()
  if (rimText && !g.round) throw tagged('RIM_NOT_SUPPORTED', 'rim text needs a round piece')
  if (!traced?.d) throw tagged('PHOTO_MISSING', 'photo face has no traced art')
  let rimPaths = []
  let photoRadiusMm = g.round ? g.r : undefined
  let rimBaselineMm
  if (rimText) {
    const rim = await layoutRim({ template, rimText, rimStyle: face.rimStyle })
    rimPaths = rim.paths
    // A portrait laid out around the rim text (portraitArea) uses the whole circle.
    if (!(traced.fillsCircle && rim.position === 'top')) photoRadiusMm = rim.photoRadiusMm
    rimBaselineMm = rim.baselineMm
  }
  const art = clearOfHole(template, g, fitArt(g, traced, photoRadiusMm), photoRadiusMm)
  if (photoRadiusMm !== undefined) photoRadiusMm *= art.k
  // The traced art is one path (its contours never cross: orientForNonzero), each rim glyph its own.
  return { designPaths: [art.d, ...rimPaths], layout: { photoRadiusMm, rimBaselineMm, artScale: art.k } }
}

/* ------------------------------------------------------------- public API */

/**
 * One face's design paths in mm, piece coordinates.
 * face: { kind: 'blank' } | { kind: 'text', text, style, dateLine? }
 *     | { kind: 'photo', photoKind, rimText?, rimStyle? } (with `traced` = traceToPaths output)
 * Returns { designPaths, designD, layout }: designPaths = one path per glyph
 * (and one for the photo art), for faceSvg; designD = them joined; layout:
 * sizes/radii used, for diagnostics.
 */
export async function buildFaceArt({ template, face, traced }) {
  const g = geometry(template)
  let art
  switch (face?.kind) {
    case 'blank':
      return { designPaths: [], designD: '', layout: {} }
    case 'text':
      art = await textArt(g, face)
      break
    case 'photo':
      art = await photoArt(g, template, face, traced)
      break
    default:
      throw tagged('BAD_FACE', `unknown face kind: ${face?.kind}`)
  }
  const designD = art.designPaths.join('')
  checkHole(template, g, designD)
  return { designPaths: art.designPaths, designD, layout: art.layout }
}

const HOLE_CLEARANCE_MM = 0.5

function segmentDistance([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/**
 * The hang hole is cut out of the piece, so no design ink may come within
 * 0.5 mm of it: no outline edge that close (each contour's sampled outline,
 * closing edge included), and the hole centre not inside the filled ink
 * (nonzero winding), which covers a hole sitting wholly inside a filled shape.
 */
const hasHole = (t) => t.holeDmm > 0 && Number.isFinite(t.holeOffsetMm)

function holeCollides(template, g, designD) {
  if (!designD || !hasHole(template)) return false
  const h = [g.cx, template.holeOffsetMm]
  const limit = template.holeDmm / 2 + HOLE_CLEARANCE_MM
  let winding = 0
  for (const s of splitSubpaths(designD)) {
    const poly = pathPoints(subpathString(s))
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j]
      const b = poly[i]
      if (segmentDistance(h, a, b) < limit) return true
      const side = (b[0] - a[0]) * (h[1] - a[1]) - (h[0] - a[0]) * (b[1] - a[1])
      if (a[1] <= h[1]) {
        if (b[1] > h[1] && side > 0) winding++
      } else if (b[1] <= h[1] && side < 0) winding--
    }
  }
  return winding !== 0
}

// Border rings are stroked, not filled: only their stroke band (centre line ±
// half the stroke) must stay clear of the hole, the disc they enclose need not.
function borderCollides(template, g) {
  if (!hasHole(template)) return false
  const h = [g.cx, template.holeOffsetMm]
  const limit = template.holeDmm / 2 + HOLE_CLEARANCE_MM + BORDER_STROKE_MM / 2
  for (const d of borderPaths(template, g)) {
    const poly = pathPoints(d)
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      if (segmentDistance(h, poly[j], poly[i]) < limit) return true
    }
  }
  return false
}

// Defence in depth: template validation keeps the hole clear of the area and
// its border, so this only fires on a template saved before those checks.
function checkHole(template, g, designD) {
  if (holeCollides(template, g, designD)) throw tagged('HOLE_COLLISION', 'the design reaches the hang hole')
  if (borderCollides(template, g)) throw tagged('HOLE_COLLISION', 'the border reaches the hang hole')
}

function borderPaths(t, g) {
  const border = t.border ?? 'none'
  if (!BORDERS.has(border)) throw tagged('BAD_TEMPLATE', `unknown border: ${border}`)
  const offsets = border === 'ring' ? [BORDER_OFFSET_MM] : border === 'double' ? [BORDER_OFFSET_MM, BORDER_OFFSET_MM + BORDER_PITCH_MM] : []
  return offsets.map((o) =>
    g.round ? circlePath(g.cx, g.cy, g.r + o) : rectPath(g.cx - g.aw / 2 - o, g.cy - g.ah / 2 - o, g.aw + 2 * o, g.ah + 2 * o),
  )
}

function guidePaths(t, g) {
  const out = [g.round ? circlePath(g.cx, g.cy, t.outerWmm / 2) : rectPath(0, 0, t.outerWmm, t.outerHmm)]
  if (t.holeDmm > 0 && Number.isFinite(t.holeOffsetMm)) out.push(circlePath(g.cx, t.holeOffsetMm, t.holeDmm / 2))
  return out
}

/**
 * The face as a real-size SVG (viewBox in mm). mode 'file' (for the workshop,
 * opened in CorelDRAW) adds the red hairline guide layer when includeOutline is
 * set and mirrors the whole drawing when mirror is set; mode 'preview' does
 * neither. The design group is identical in both. Pass designPaths (one
 * <path> each, from buildFaceArt) or a single designD.
 */
export function faceSvg({ template, designPaths, designD, mode }) {
  if (mode !== 'file' && mode !== 'preview') throw tagged('BAD_MODE', `unknown face svg mode: ${mode}`)
  const g = geometry(template)
  const W = num(template.outerWmm)
  const H = num(template.outerHmm)
  const file = mode === 'file'
  const tf = file && template.mirror ? ` transform="matrix(-1 0 0 1 ${W} 0)"` : ''
  const paths = (designPaths ?? [designD]).filter(Boolean)
  const design = [
    ...paths.map((d) => `<path d="${d}"/>`),
    ...borderPaths(template, g).map((d) => `<path d="${d}" fill="none" stroke="#000" stroke-width="${num(BORDER_STROKE_MM)}"/>`),
  ].join('')
  let guide = ''
  if (file && template.includeOutline) {
    const hair = num(template.hairlineMm > 0 ? template.hairlineMm : 0.1)
    guide =
      `<g id="guide" inkscape:groupmode="layer" inkscape:label="${GUIDE_LAYER_NAME}" fill="none" stroke="#FF0000" stroke-width="${hair}"${tf}>` +
      `<title>${GUIDE_LAYER_NAME}</title>` +
      guidePaths(template, g).map((d) => `<path d="${d}"/>`).join('') +
      `</g>`
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ` +
    `width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">` +
    `<g id="design" inkscape:groupmode="layer" inkscape:label="${DESIGN_LAYER_NAME}" fill="#000" fill-rule="nonzero" stroke="none"${tf}>${design}</g>` +
    guide +
    `</svg>\n`
  )
}
