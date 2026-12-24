import sharp from 'sharp'
import potrace from 'potrace'
import { toFile } from 'openai'
import { tagged } from './errors.server.js'
import { getClient, isRefusal, PHOTO_MODEL, sniffImageType } from './photoTryon.server.js'

/**
 * Custom engraving: a shopper's photo -> engraving line art -> 1-bit bitmap ->
 * vector path data that a later step places on the metal piece.
 */

const MAX_SIDE = 1536
const MIN_SIDE = 256

/**
 * Decode, apply EXIF orientation, cap the longest side, return PNG bytes.
 * Throws BAD_PHOTO for anything that isn't a usable image.
 */
export async function normalisePhoto(bytes) {
  if (!Buffer.isBuffer(bytes) || !sniffImageType(bytes)) throw tagged('BAD_PHOTO', 'not a JPEG, PNG or WebP image')
  let out
  try {
    out = await sharp(bytes, { failOn: 'error' })
      .rotate() // EXIF orientation; also strips the tag
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true })
  } catch {
    throw tagged('BAD_PHOTO', 'image could not be decoded')
  }
  const { width, height } = out.info
  if (Math.min(width, height) < MIN_SIDE) throw tagged('BAD_PHOTO', `photo is too small (${width}x${height}, need at least ${MIN_SIDE}px)`)
  return { bytes: out.data, width, height }
}

export const LINE_ART_PROMPTS = {
  person: `Turn the photo into a bold black and white stencil portrait for laser engraving on a small metal medallion, like a high-contrast two-tone vector portrait.

Output: solid pure black shapes on a pure white background. Nothing else: no grey, no colour, no gradients, no paper texture, no border or frame.
Style: large flat areas of solid black and clean white, with crisp smooth edges. Fill dark hair, beards, eyebrows and dark clothing with solid black, keeping only a few bold white highlights to show their shape. Leave skin white, and draw the eyes, nose, mouth, ears and jaw with a few simple solid black shapes and bold lines. Draw light clothing as white with bold black outlines and only its main folds, collar and buttons.
Never use hatching, cross-hatching, stippling, dots, sketchy strokes or fine texture. The portrait is engraved only about 25 mm wide, so every black line and every white gap must be thick enough to survive at that size: leave out any detail that would need a thin line.
Framing: draw only the person (or the people) in the photo, with plain white behind them. Show the head and shoulders down to the chest, large and centred, with the whole head and hair inside the image and a small white margin above it. If there are two or more people, bring them close together and draw them a little smaller, so that every head and both outer shoulders are complete. The shoulders and clothing must run off the bottom edge of the image, with no fade, sketchy edge or cut-off line there.
Likeness: this is a keepsake of a real person, so the likeness must stay faithful. Keep the exact face shape, facial features, expression, distinguishing marks, hairstyle, hairline, facial hair, head covering and glasses as in the photo. Do not beautify, slim, smooth, age or de-age the person, and do not change their ethnicity or identity. Do not invent jewellery, text or accessories that are not in the photo.`,
  logo: `Redraw the logo or emblem in the photo as clean flat black vector-style artwork for laser engraving on metal.

Output: solid pure black shapes and lines on a pure white background. Nothing else: no grey, no colour, no gradients, no shadows, no reflections, no 3D or chrome effects, no bevels.
Fidelity: keep the geometry, proportions and every letter and number of the original exactly as they are. Do not restyle, redesign, simplify away, add, translate or correct any shape or lettering. Where the original uses colour or tone to separate parts, use solid black and white (or thin white gaps) to keep them readable.
Subject only: draw just the logo or emblem itself, remove the car, surface, wall or any other background, and centre it with a small white margin.`,
}

/**
 * One images.edit call: photo in, line-art PNG out. onUsage(usage | null,
 * model) is called whenever the call returned (no throw): a returned call is
 * billed whether or not the response carries a usage field.
 */
export async function renderLineArt({ photo, kind, onUsage }) {
  const prompt = LINE_ART_PROMPTS[kind]
  if (!prompt) throw tagged('BAD_KIND', `unknown line-art kind: ${kind}`)
  const type = sniffImageType(photo) ?? 'image/png'
  let response
  try {
    response = await getClient().images.edit({
      model: PHOTO_MODEL,
      image: await toFile(photo, `photo.${type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png'}`, { type }),
      prompt,
      size: '1024x1024',
      quality: 'medium',
      background: 'opaque',
      output_format: 'png',
      n: 1,
    })
  } catch (error) {
    if (isRefusal(error)) throw tagged('PHOTO_REFUSED', error.message)
    throw tagged('AI_FAILED', error?.message ?? String(error))
  }
  if (onUsage) await onUsage(response?.usage ?? null, PHOTO_MODEL)
  const b64 = response?.data?.[0]?.b64_json
  if (!b64) throw tagged('AI_FAILED', 'no image in response')
  return Buffer.from(b64, 'base64')
}

/** The drawing as strict black/white, cut to its ink: { data: PNG, info }. */
async function trimmedInk(png, { threshold = 160 } = {}) {
  let bw
  try {
    bw = await sharp(png)
      .flatten({ background: '#ffffff' })
      .greyscale()
      .threshold(threshold)
      .png()
      .toBuffer()
  } catch (error) {
    throw tagged('AI_FAILED', `line art could not be decoded: ${error?.message ?? error}`)
  }

  const { data: px } = await sharp(bw).raw().toBuffer({ resolveWithObject: true })
  if (!px.includes(0)) throw tagged('EMPTY_LINE_ART', 'line art has no drawn pixels')
  return sharp(bw).trim({ background: '#ffffff', threshold: 10 }).toBuffer({ resolveWithObject: true })
}

/**
 * Line art -> strict black/white bitmap, trimmed to the drawing and padded to a
 * square (so the engraving area scales it without distortion).
 */
export async function toBitmap(png, opts) {
  const trimmed = await trimmedInk(png, opts)
  const { width, height } = trimmed.info
  const side = Math.max(width, height)
  const margin = Math.max(2, Math.round(side * 0.02))
  const full = side + margin * 2
  const left = Math.floor((full - width) / 2)
  const top = Math.floor((full - height) / 2)
  return sharp(trimmed.data)
    .extend({
      top,
      bottom: full - height - top,
      left,
      right: full - width - left,
      background: '#ffffff',
    })
    .greyscale()
    .threshold(128)
    .toColourspace('b-w')
    .png({ colours: 2 })
    .toBuffer()
}

// The top part of a portrait that must never be cut. Half is enough (the circle
// is widest there) and stops short of broad shoulders, which may be.
const HEAD_ZONE = 0.5
const HEAD_MARGIN = 0.03 // clear space around the head, as a fraction of the circle's radius

/**
 * A bust that fills a round piece, as on the client's own medallions: the
 * drawing stands on the bottom of the circle, as large as it can be with the
 * whole head inside, and the circle cuts the shoulders. `area` (portraitArea,
 * circle radius = 1, y down from its centre): the art may use the circle of
 * radius `inner`, and the whole circle below y = `openBelow` (clear of the rim
 * text). Returns a bitmap whose inscribed circle is that whole circle, or null
 * when the head fits at no useful size (a very wide drawing).
 */
export async function portraitBitmap(png, { inner, openBelow }) {
  const trimmed = await trimmedInk(png)
  const { data, info } = await sharp(trimmed.data).greyscale().raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info
  const ink = (x, y) => data[(y * width + x) * channels] < 128
  const rows = [] // [y, first ink x, last ink x] of the head
  let x0 = width
  let x1 = -1
  for (let y = 0; y < height * HEAD_ZONE; y++) {
    let first = -1
    let last = -1
    for (let x = 0; x < width; x++) {
      if (!ink(x, y)) continue
      if (first < 0) first = x
      last = x
    }
    if (first < 0) continue
    rows.push([y, first, last + 1])
    x0 = Math.min(x0, first)
    x1 = Math.max(x1, last + 1)
  }
  const cx = (x0 + x1) / 2
  const allowed = (x, y, gap) => {
    const d = Math.hypot(x, y)
    return d <= inner - gap || (d <= 1 - gap && y >= openBelow + gap)
  }
  // `size` = the drawing's height in radii: the largest that keeps the head clear.
  const fits = (size) => {
    const s = size / height
    return rows.every(([y, a, b]) => {
      const top = 1 - (height - y) * s
      return allowed((a - cx) * s, top, HEAD_MARGIN) && allowed((b - cx) * s, top, HEAD_MARGIN)
    })
  }
  let size = 2
  while (size >= 0.8 && !fits(size)) size -= 0.01
  if (size < 0.8) return null

  const r = Math.ceil(height / size)
  const side = r * 2
  const out = Buffer.alloc(side * side, 255)
  const left = Math.round(r - cx)
  const top = side - height
  for (let y = Math.max(0, -top); y < height; y++) {
    for (let x = Math.max(0, -left); x < width && x + left < side; x++) {
      if (ink(x, y) && allowed((x + left + 0.5 - r) / r, (y + top + 0.5 - r) / r, 1 / r)) out[(y + top) * side + x + left] = 0
    }
  }
  return sharp(out, { raw: { width: side, height: side, channels: 1 } }).toColourspace('b-w').png({ colours: 2 }).toBuffer()
}

/** Bitmap -> one SVG path (black fill only) plus the square viewBox it lives in. */
export async function traceToPaths(bitmap) {
  const { width, height } = await sharp(bitmap).metadata()
  const svg = await new Promise((resolve, reject) => {
    potrace.trace(bitmap, { turdSize: 4, optTolerance: 0.3, color: '#000000', background: 'transparent' }, (error, out) =>
      error ? reject(error) : resolve(out),
    )
  })
  const d = [...svg.matchAll(/\sd="([^"]*)"/g)].map((m) => m[1]).join(' ').trim()
  if (!d) throw tagged('EMPTY_LINE_ART', 'trace produced no paths')
  return { d, viewBox: [0, 0, width, height] }
}
