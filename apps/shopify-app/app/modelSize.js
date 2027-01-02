// The per-model size slider on each Models card. Same span as the theme block's
// "Glasses size" setting (0.5-2.5x) so the two read alike, with a finer step:
// this one tunes a single model on top of that store-wide value. The engine
// multiplies the two together, so 1 leaves a model's automatic fit unchanged.
// Shared by the card (client) and the action that saves it (server).
export const MODEL_SIZE_MIN = 0.5
export const MODEL_SIZE_MAX = 2.5
export const MODEL_SIZE_STEP = 0.05
export const MODEL_SIZE_DEFAULT = 1

/**
 * A submitted size, snapped to the slider's step, or null when it is not a
 * number inside the range. Out-of-range values are refused rather than clamped:
 * a clamped save would quietly differ from what the merchant chose.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseModelSize(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value < MODEL_SIZE_MIN || value > MODEL_SIZE_MAX) return null
  return Number((Math.round(value / MODEL_SIZE_STEP) * MODEL_SIZE_STEP).toFixed(2))
}

/**
 * What a released slider should save: the snapped size, or null when there is
 * nothing to save (an unparseable value, or the thumb let go where it started).
 * @param {unknown} raw
 * @param {number} saved
 * @returns {number | null}
 */
export function sizeToSubmit(raw, saved) {
  const size = parseModelSize(raw)
  return size === null || size === saved ? null : size
}

/** "1×", "1.25×", "1.5×" -- no trailing zeros. */
export function formatModelSize(value) {
  return `${Number(Number(value).toFixed(2))}×`
}

// The real frame's width, typed by the merchant. The automatic fit stretches
// every frame to the shopper's face, so a narrow and a wide frame look the same;
// a typed width sizes it against a typical frame instead. 145 mm is the width
// calibration already assumes for an adult frame (CANONICAL_FRONT_WIDTH_M).
// shortcut: compares frames, it does not measure the shopper, so this is not
// real size; upgrade once ?truesize=1 has been checked on real people.
export const FRAME_WIDTH_MIN = 100
export const FRAME_WIDTH_MAX = 180
export const TYPICAL_FRAME_WIDTH = 145

/**
 * A submitted width in whole mm, null when the box was emptied, or undefined
 * when it is not a width a frame can have (a lens size, centimetres, inches).
 * @param {unknown} raw
 * @returns {number | null | undefined}
 */
export function parseFrameWidth(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null
  const value = Number(raw)
  return value >= FRAME_WIDTH_MIN && value <= FRAME_WIDTH_MAX ? Math.round(value) : undefined
}

/**
 * The size the try-on window multiplies the automatic fit by: the slider times
 * the typed width against a typical frame.
 * @param {{ sizeMultiplier?: number, frameWidthMm?: number | null }} asset
 */
export function servedModelSize({ sizeMultiplier, frameWidthMm }) {
  return frameWidthMm ? sizeMultiplier * (frameWidthMm / TYPICAL_FRAME_WIDTH) : sizeMultiplier
}

/**
 * The size fields of a try-on config. The typed width travels along for the
 * window's real-size test mode, and only when there is one, so a model without a
 * width is served exactly as before.
 * @param {{ sizeMultiplier?: number, frameWidthMm?: number | null }} asset
 */
export function servedSize(asset) {
  return {
    sizeMultiplier: servedModelSize(asset),
    ...(asset.frameWidthMm ? { frameWidthMm: asset.frameWidthMm } : {}),
  }
}

/** What a saved width does, in the merchant's words. */
export function describeFrameWidth(frameWidthMm) {
  if (!frameWidthMm) return 'Optional. Measure straight across the front, edge to edge.'
  const percent = Math.round((frameWidthMm / TYPICAL_FRAME_WIDTH - 1) * 100)
  if (percent === 0) return `Shown at the automatic fit, like a typical ${TYPICAL_FRAME_WIDTH} mm frame.`
  return `Shown ${Math.abs(percent)}% ${percent < 0 ? 'smaller' : 'bigger'} than a typical ${TYPICAL_FRAME_WIDTH} mm frame.`
}
