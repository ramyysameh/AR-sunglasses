/**
 * The iris measured in the picture itself.
 *
 * MediaPipe's iris ring is the guess, not the answer: against the visible edge
 * it read 4%, 10% and 2% too wide on three test faces. The
 * error differs per face, so no constant removes it, and a wide iris means a
 * small PD and a frame drawn too big by the same share.
 *
 * The edge is where dark iris meets white, so this finds the circle with the
 * strongest dark-to-light step across it, using only the two sides: the lids
 * cover the top and often the bottom.
 */

/** Arc used on each side, degrees from horizontal; negative is up, under the lid. */
const ARC_DEG = [-20, -10, 0, 10, 20, 30, 40]
/** Smallest light-minus-dark step, out of 255, that counts as an edge. */
const MIN_STEP = 12
/** How far the tracker's centre and radius can be off, as a share of its radius. */
const CENTRE_SPAN = 0.2
const RADIUS_MIN = 0.8
const RADIUS_MAX = 1.1
/** A best circle this close to either limit is where the search was cut off, not an edge. */
const RADIUS_MARGIN = 0.015
/**
 * Price of the two sides not matching. In a light eye a circle shifted sideways
 * touches the pupil on one side and the real edge on the other, two strong
 * steps: black and iris across one, iris and white across the other.
 */
const UNEVEN_COST = 0.5

const ARC = ARC_DEG.map((deg) => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)])

function sample({ data, width }, x, y) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const i = y0 * width + x0
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) +
    (data[i + width] * (1 - fx) + data[i + width + 1] * fx) * fy
}

/** How far from the guess the search can look, px. */
const reachOf = (R) => R * (RADIUS_MAX + CENTRE_SPAN + 0.06) + Math.max(1, R * 0.08) + 2

/**
 * The step across the circle on one side (-1 left, 1 right), and how light it is
 * just outside and inside. The strongest and weakest points are left out, so one
 * reflection or eyelash does not outvote the rest.
 */
function readSide(image, x, y, r, half, side) {
  let sum = 0
  let out = 0
  let low = Infinity
  let high = -Infinity
  for (const [cos, sin] of ARC) {
    const outside = sample(image, x + side * cos * (r + half), y + sin * (r + half))
    const step = outside - sample(image, x + side * cos * (r - half), y + sin * (r - half))
    sum += step
    out += outside
    if (step < low) low = step
    if (step > high) high = step
  }
  return { step: (sum - low - high) / (ARC.length - 2), outside: out / ARC.length, inside: (out - sum) / ARC.length }
}

/**
 * @param {{data: ArrayLike<number>, width: number, height: number}} image grey, 0-255
 * @param {{x: number, y: number, diameter: number}} guess the tracker's iris, image px
 * @returns {{x: number, y: number, diameter: number} | null} null when no clear edge
 */
export function fitIris(image, guess) {
  const R = guess.diameter / 2
  const half = Math.max(1, R * 0.08)
  const reach = reachOf(R)
  if (!(R > 0) || guess.x < reach || guess.y < reach ||
    guess.x > image.width - reach || guess.y > image.height - reach) return null

  let best = { score: -Infinity, x: guess.x, y: guess.y, r: R, weak: 0 }
  const search = (from, spanXY, spanR, step) => {
    const centre = { ...from }
    for (let dr = -spanR; dr <= spanR + 1e-9; dr += step) {
      const r = centre.r + dr * R
      if (r < RADIUS_MIN * R || r > RADIUS_MAX * R) continue
      for (let dy = -spanXY * 0.6; dy <= spanXY * 0.6 + 1e-9; dy += step) {
        for (let dx = -spanXY; dx <= spanXY + 1e-9; dx += step) {
          const x = centre.x + dx * R
          const y = centre.y + dy * R
          const left = readSide(image, x, y, r, half, -1)
          const right = readSide(image, x, y, r, half, 1)
          const weak = Math.min(left.step, right.step)
          // Both sides have to be edges, of the same thing; the weaker one counts most.
          const score = weak + 0.5 * Math.max(left.step, right.step) -
            UNEVEN_COST * (Math.abs(left.outside - right.outside) + Math.abs(left.inside - right.inside))
          if (score > best.score) best = { score, x, y, r, weak }
        }
      }
    }
  }
  search(best, CENTRE_SPAN, 0.2, 0.05)
  search(best, 0.06, 0.06, 0.02)
  const share = best.r / R
  if (share < RADIUS_MIN + RADIUS_MARGIN || share > RADIUS_MAX - RADIUS_MARGIN) return null
  return best.weak >= MIN_STEP ? { x: best.x, y: best.y, diameter: best.r * 2 } : null
}

/** Reads just the two eyes out of the camera picture, so a full frame is never copied. */
export class IrisReader {
  /**
   * @param {HTMLVideoElement} video
   * @param {{x: number, y: number, diameter: number}} guess the tracker's iris, video px
   * @returns {number | null} iris diameter, video px
   */
  read(video, guess) {
    const reach = Math.ceil(reachOf(guess.diameter / 2)) + 1
    const size = reach * 2
    const left = Math.round(guess.x) - reach
    const top = Math.round(guess.y) - reach
    this.ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const { ctx } = this
    if (!ctx || !(size > 0)) return null
    // An eye cut off by the edge of the picture has no second side to measure.
    if (left < 0 || top < 0 || left + size > video.videoWidth || top + size > video.videoHeight) return null
    if (ctx.canvas.width !== size) ctx.canvas.width = ctx.canvas.height = size
    let rgba
    try {
      ctx.drawImage(video, left, top, size, size, 0, 0, size, size)
      rgba = ctx.getImageData(0, 0, size, size).data
    } catch {
      return null // no picture to read yet
    }
    const data = new Float32Array(size * size)
    for (let i = 0; i < data.length; i += 1) {
      data[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]
    }
    const fit = fitIris({ data, width: size, height: size }, { x: guess.x - left, y: guess.y - top, diameter: guess.diameter })
    return fit?.diameter ?? null
  }
}
