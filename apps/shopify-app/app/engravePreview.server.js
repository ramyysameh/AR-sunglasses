import sharp from 'sharp'
import { tagged } from './errors.server.js'

/**
 * Custom engraving previews: the face's preview SVG (the same design paths the
 * workshop file carries) rasterised into an "engraved" texture and laid onto a
 * photo, so what the shopper approves is what gets cut.
 *
 * Ellipse = { cx, cy, rx, ry, rot } in source-image pixels, rot in degrees
 * (clockwise, as sharp and the image's y-down axis read it). The piece outline
 * (outerWmm × outerHmm, the SVG viewBox) is fitted onto the ellipse's
 * 2rx × 2ry box, then turned by rot about the ellipse centre.
 */

const INK = [0x2b, 0x2b, 0x2b] // dark engraved line
const INK_ALPHA = 0.85
const LIGHT_ALPHA = 0.5 // 1 px light emboss, down-right of every line (the lit edge of the cut)
const CLOSEUP_MAX_PX = 1200
const MODEL_MAX_PX = 1400
const MARK_MAX_RADIUS_X = 2 // a mark's radius may be at most this many times the photo's long side
const JPEG = { quality: 85, chromaSubsampling: '4:4:4' }

function viewBoxOf(svg) {
  const m = /<svg\b[^>]*\sviewBox="\s*([-\d.eE+]+)[\s,]+([-\d.eE+]+)[\s,]+([-\d.eE+]+)[\s,]+([-\d.eE+]+)\s*"/.exec(svg)
  if (!m) throw tagged('BAD_SVG', 'preview svg has no viewBox')
  const [w, h] = [Number(m[3]), Number(m[4])]
  if (!(w > 0 && h > 0)) throw tagged('BAD_SVG', 'preview svg has an empty viewBox')
  return { w, h }
}

// Re-size the root element to pixels (librsvg would otherwise read the mm
// width/height at its default density) and let the viewBox stretch to fit.
function pixelSvg(svg, w, h) {
  return svg.replace(/<svg\b[^>]*>/, (tag) => {
    const bare = tag
      .replace(/\s(?:width|height|preserveAspectRatio)="[^"]*"/g, '')
      .replace(/>$/, '')
    return `${bare} width="${w}" height="${h}" preserveAspectRatio="none">`
  })
}

/** Engraved look of `svg` at exactly w × h px: raw RGBA (premultiplied-free, 4 channels). */
async function textureRaw(svg, w, h) {
  const { data } = await sharp(Buffer.from(pixelSvg(svg, w, h)))
    .resize(w, h, { fit: 'fill' })
    .ensureAlpha()
    .extractChannel('alpha')
    .raw()
    .toBuffer({ resolveWithObject: true })
  const out = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const a = (data[i] / 255) * INK_ALPHA
      // lit edge only where the line itself is not, so a line's body stays pure ink
      const l = x > 0 && y > 0 ? (data[i - w - 1] / 255) * LIGHT_ALPHA * (1 - data[i] / 255) : 0
      const outA = a + l * (1 - a)
      const o = i * 4
      if (outA > 0) {
        for (let c = 0; c < 3; c++) out[o + c] = Math.round((INK[c] * a + 255 * l * (1 - a)) / outA)
      }
      out[o + 3] = Math.round(outA * 255)
    }
  }
  return { data: out, w, h }
}

const toPng = ({ data, w, h }) => sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()

/**
 * The face as an engraving texture: dark lines (#2b2b2b, 85 % alpha) with a 1 px
 * light emboss offset, transparent elsewhere. `sizePx` is the longest side; the
 * other follows the piece's aspect.
 */
export async function engraveTexture(previewSvg, sizePx) {
  const n = Math.round(sizePx)
  if (!(n >= 1)) throw tagged('BAD_SIZE', `bad texture size: ${sizePx}`)
  const vb = viewBoxOf(previewSvg)
  const k = n / Math.max(vb.w, vb.h)
  return toPng(await textureRaw(previewSvg, Math.max(1, Math.round(vb.w * k)), Math.max(1, Math.round(vb.h * k))))
}

function checkEllipse(e) {
  for (const k of ['cx', 'cy', 'rx', 'ry']) if (!Number.isFinite(e?.[k])) throw tagged('BAD_ELLIPSE', `bad ellipse ${k}`)
  if (!(e.rx > 0 && e.ry > 0)) throw tagged('BAD_ELLIPSE', 'ellipse radii must be positive')
  if (e.rot !== undefined && !Number.isFinite(e.rot)) throw tagged('BAD_ELLIPSE', 'bad ellipse rot')
}

// Lay the engraved face on the photo inside `ellipse`, then fit to maxPx.
// The photo is turned upright (EXIF) and shrunk to maxPx first, the ellipse
// scaled with it, so the texture and the composite are only ever built at the
// output size.
async function engrave({ photo, ellipse, svg, maxPx }) {
  checkEllipse(ellipse)
  const meta = await sharp(photo).metadata()
  const sideways = (meta.orientation ?? 1) >= 5
  const W0 = sideways ? meta.height : meta.width
  const H0 = sideways ? meta.width : meta.height
  if (!(W0 > 0 && H0 > 0)) throw tagged('BAD_PHOTO', 'photo has no size')
  if (Math.max(ellipse.rx, ellipse.ry) > MARK_MAX_RADIUS_X * Math.max(W0, H0)) {
    throw tagged('BAD_MARK', 'the mark is far larger than the photo')
  }
  const { data: base, info } = await sharp(photo)
    .rotate()
    .resize({ width: maxPx, height: maxPx, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const k = W / W0
  const cx = ellipse.cx * k
  const cy = ellipse.cy * k
  const tw = Math.max(1, Math.round(ellipse.rx * 2 * k))
  const th = Math.max(1, Math.round(ellipse.ry * 2 * k))
  let overlay = sharp(await toPng(await textureRaw(svg, tw, th)))
  if (ellipse.rot) overlay = sharp(await overlay.rotate(ellipse.rot, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer())
  const { data, info: oi } = await overlay.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  // Top-left of the rotated overlay in photo pixels; crop whatever hangs off the photo.
  const left = Math.round(cx - oi.width / 2)
  const top = Math.round(cy - oi.height / 2)
  const x0 = Math.max(0, -left)
  const y0 = Math.max(0, -top)
  const x1 = Math.min(oi.width, W - left)
  const y1 = Math.min(oi.height, H - top)
  let img = sharp(base, { raw: { width: W, height: H, channels: info.channels } })
  if (x1 > x0 && y1 > y0) {
    const cropped = await sharp(data, { raw: { width: oi.width, height: oi.height, channels: 4 } })
      .extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 })
      .png()
      .toBuffer()
    img = img.composite([{ input: cropped, left: left + x0, top: top + y0 }])
  }
  return img.jpeg(JPEG).toBuffer()
}

/**
 * Close-up: `mark` is the OUTER edge of the piece in the photo. JPEG q85, max 1200 px.
 */
export function renderCloseUp({ photo, mark, svg }) {
  return engrave({ photo, ellipse: mark, svg, maxPx: CLOSEUP_MAX_PX })
}

/**
 * On model: `ellipse` marks the piece's face in the photo, fitted the same way.
 * JPEG q85, max 1400 px.
 */
export function renderOnModel({ photo, ellipse, svg }) {
  return engrave({ photo, ellipse, svg, maxPx: MODEL_MAX_PX })
}
