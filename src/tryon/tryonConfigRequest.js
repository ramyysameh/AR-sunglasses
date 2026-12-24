/** Waits before the second and third tries. */
const RETRY_DELAYS_MS = [500, 1500]

/** One try's limit. Above the 10 s after which the app itself answers 503. */
const TRY_TIMEOUT_MS = 12_000

/** No try starts later than this, so slow failures cannot stack up. */
const LAST_START_MS = 15_000

/**
 * Why the shop's glasses cannot be shown. It rejects the SKU key the provider
 * awaits, which ends the session and releases the camera; main() then shows the
 * message, with a "Try again" button when `recoverable`.
 *
 * There is deliberately no fallback to the default frame: that put this app's
 * own glasses on the shopper's face on someone else's product page.
 */
export class TryonConfigError extends Error {
  /** @param {string} message @param {{ recoverable: boolean, cause?: unknown }} options */
  constructor(message, { recoverable, cause }) {
    super(message)
    this.name = 'TryonConfigError'
    this.recoverable = recoverable
    this.cause = cause
  }
}

/** The app's definite "no" for this shop or product, or null if trying again might help. */
function refusal(status) {
  // No plan, or past the grace period.
  if (status === 402) return 'Try-on isn’t available for this store right now.'
  if (status === 408 || status === 429) return null
  if (status >= 400 && status < 500) return 'Try-on isn’t available for this product right now.'
  return null
}

function isValidPayload(payload) {
  const fit = payload?.fitMetadata
  return Boolean(payload?.modelUrl && fit && Number.isFinite(fit.frameWidthMeters) &&
    fit.bridgeAnchor && fit.leftHinge && fit.rightHinge)
}

async function requestOnce(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TRY_TIMEOUT_MS)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) {
      const cause = new Error(`tryon-config request failed with status ${response.status}`)
      const message = refusal(response.status)
      throw message ? new TryonConfigError(message, { recoverable: false, cause }) : cause
    }
    const payload = await response.json()
    if (!isValidPayload(payload)) throw new Error('invalid tryon-config payload')
    return payload
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Requests a product's try-on config, riding out brief failures: the app
 * answers 503 when its database is slow to wake, and the next request works.
 * @param {string} url
 * @returns {Promise<{ modelUrl: string, fitMetadata: object, sizeMultiplier?: number }>}
 * @throws {TryonConfigError}
 */
export async function fetchTryonConfig(url) {
  const started = Date.now()
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestOnce(url)
    } catch (error) {
      if (error instanceof TryonConfigError) throw error
      console.warn(`Try-on config request ${attempt + 1} failed:`, error)
      const delay = RETRY_DELAYS_MS[attempt]
      if (delay === undefined || Date.now() - started + delay > LAST_START_MS) {
        throw new TryonConfigError('We couldn’t load these glasses. Please try again.', { recoverable: true, cause: error })
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}
