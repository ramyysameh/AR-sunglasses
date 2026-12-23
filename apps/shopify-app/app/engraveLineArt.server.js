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
  person: `Redraw the photo as a hand-drawn engraving portrait, in the style of classic pen-and-ink line art made for laser engraving on metal.

Output: pure black lines on a pure white background. Nothing else: no grey, no colour, no shading fills, no gradients, no paper texture, no border or frame.
Style: clean confident black outlines for the face, features, hair and clothing. Show shadow and depth only with hatching and cross-hatching lines (for hair, clothing folds and the shaded side of the face), never with grey tone or solid filled areas. Keep line weight even and bold enough to engrave; avoid hairline details.
Subject only: draw the person (or the people) in the photo and remove the whole background, leaving plain white behind them. Crop loosely around the head and shoulders and keep them centred with a small white margin.
Likeness: this is a keepsake of a real person, so the likeness must stay faithful. Keep the exact face shape, facial features, expression, skin tone details such as moles or lines, hairstyle, hairline, facial hair, head covering and glasses as in the photo. Do not beautify, slim, smooth, age or de-age the person, and do not change their ethnicity or identity. Do not invent jewellery, text or accessories that are not in the photo.`,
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

/**
 * Line art -> strict black/white bitmap, trimmed to the drawing and padded to a
 * square (so the engraving area scales it without distortion).
 */
export async function toBitmap(png, { threshold = 160 } = {}) {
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
  const trimmed = await sharp(bw).trim({ background: '#ffffff', threshold: 10 }).toBuffer({ resolveWithObject: true })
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
