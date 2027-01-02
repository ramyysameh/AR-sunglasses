import { describe, it, expect } from 'vitest'
import { fitIris, IrisReader } from '../../src/fit/irisEdge.js'

/** A grey picture of one eye: skin, white, an iris of a known width, pupil, lids, a window reflection. */
function eye({ diameter = 30, cx = 80.3, cy = 55.6, iris = 70, limbus = 45, white = 190, skin = 130, upperLid = 0.55, lowerLid = 0.85, glint = true, noise = 0, blur = 1, pupil = 0.4, shade = 0 } = {}) {
  const w = 160, h = 110, r = diameter / 2
  const at = (x, y) => {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy)
    if (dy < -upperLid * r || dy > lowerLid * r || Math.abs(dx) > 1.9 * r) return skin
    if (glint && Math.hypot(dx - 0.3 * r, dy + 0.3 * r) < 0.2 * r) return 250
    if (d < pupil * r) return 15
    if (d < r) return d > 0.85 * r ? limbus : iris
    return white
  }
  const data = new Float32Array(w * h)
  let seed = 7
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5 }
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    let sum = 0, n = 0
    for (let sy = -blur; sy <= blur; sy += 0.5) for (let sx = -blur; sx <= blur; sx += 0.5) { sum += at(x + sx, y + sy); n += 1 }
    data[y * w + x] = (sum / n) * (1 - (shade * x) / w) + rand() * noise
  }
  return { data, width: w, height: h }
}

const within = (image, guess, truth, share) => {
  const fit = fitIris(image, guess)
  expect(fit).not.toBeNull()
  expect(Math.abs(fit.diameter / truth - 1)).toBeLessThan(share)
}

describe('fitIris', () => {
  it.each([14, 20, 30, 44])('finds the real edge of a %i px iris', (diameter) => {
    within(eye({ diameter }), { x: 80, y: 55, diameter }, diameter, 0.03)
  })

  // What the tracker does on the test faces: up to 15% too wide and off centre.
  it.each([0.95, 1.05, 1.12, 1.2])('is not fooled by a tracker guess %f times the real width', (wrong) => {
    within(eye(), { x: 77.5, y: 56.5, diameter: 30 * wrong }, 30, 0.03)
  })

  it('reads light eyes, whose iris is close to the white', () => {
    within(eye({ iris: 140, limbus: 110 }), { x: 80, y: 55, diameter: 32 }, 30, 0.04)
  })

  // A wrong circle touching the pupil on one side read these 30% too small.
  it.each([0.3, 0.45, 0.6])('is not caught by the pupil of a light eye, pupil %f of the iris', (pupil) => {
    for (const wrong of [0.95, 1.05, 1.15]) for (const dx of [-3, 0, 3]) {
      within(eye({ iris: 140, limbus: 110, pupil }), { x: 80 + dx, y: 55, diameter: 30 * wrong }, 30, 0.04)
    }
  })

  it('reads a face lit from one side', () => {
    within(eye({ shade: 0.5 }), { x: 80, y: 55, diameter: 33 }, 30, 0.04)
  })

  it('reads a noisy picture', () => {
    within(eye({ noise: 30 }), { x: 80, y: 55, diameter: 33 }, 30, 0.04)
  })

  it('refuses an eye whose edge cannot be seen', () => {
    expect(fitIris(eye({ white: 72, iris: 70, limbus: 70, glint: false }), { x: 80, y: 55, diameter: 30 })).toBeNull()
  })

  // The circle it stops on is then the smallest or largest it may try, not an edge:
  // on portraits of real people these were the readings 20% and more out.
  it.each([1.35, 0.8])('refuses when the edge lies outside the search, guess %f times the real width', (wrong) => {
    expect(fitIris(eye(), { x: 80, y: 55, diameter: 30 * wrong })).toBeNull()
  })

  it('refuses a guess that runs off the picture', () => {
    expect(fitIris(eye(), { x: 5, y: 55, diameter: 30 })).toBeNull()
  })
})

describe('IrisReader', () => {
  const video = { videoWidth: 720, videoHeight: 1280 }

  it('does not measure an eye cut off by the edge of the picture', () => {
    const reader = new IrisReader()
    reader.ctx = { canvas: {}, drawImage: () => { throw new Error('should not be read') } }
    expect(reader.read(video, { x: 20, y: 600, diameter: 40 })).toBeNull()
    expect(reader.read(video, { x: 710, y: 600, diameter: 40 })).toBeNull()
  })

  it('measures a whole eye, in video pixels', () => {
    const reader = new IrisReader()
    const picture = eye()
    // The crop is centred on the guess, so serve the drawn eye around its own centre.
    reader.ctx = {
      canvas: {},
      drawImage(_, left, top, size) { this.left = left - 300; this.top = top - 600; this.size = size },
      getImageData() {
        const data = new Uint8ClampedArray(this.size * this.size * 4)
        for (let y = 0; y < this.size; y += 1) for (let x = 0; x < this.size; x += 1) {
          const v = picture.data[(y + this.top) * picture.width + x + this.left] ?? 130
          data.fill(v, (y * this.size + x) * 4, (y * this.size + x) * 4 + 4)
        }
        return { data }
      },
    }
    expect(Math.abs(reader.read(video, { x: 380, y: 655, diameter: 33 }) / 30 - 1)).toBeLessThan(0.03)
  })
})
