import { requestWithRetry } from './requestWithRetry.js'

const TRIES = 3

/**
 * Why the shop's glasses cannot be shown. It ends the session and releases the
 * camera; main() then shows the message, with a "Try again" button when
 * `recoverable`.
 *
 * There is deliberately no fallback to the default frame: that put this app's
 * own glasses on the shopper's face on someone else's product page.
 */
export class GlassesUnavailableError extends Error {
  /** @param {string} message @param {{ recoverable: boolean, cause?: unknown }} options */
  constructor(message, { recoverable, cause }) {
    super(message)
    this.name = 'GlassesUnavailableError'
    this.reason = recoverable ? 'glasses-failed' : 'glasses-refused'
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

/**
 * Requests something the shop's glasses need, riding out brief failures: the
 * app fails when its database is slow to wake, and the next request works.
 * @template T
 * @param {string} url
 * @param {object} options
 * @param {string} options.what names the request in the console
 * @param {(response: Response, heard: () => void) => Promise<T>} options.read
 *   Reads the answer; throwing counts as a failed try. Calling `heard` restarts
 *   the `silenceMs` clock.
 * @param {number} options.silenceMs one try is abandoned after this long
 * @param {number} options.lastStartMs no try starts later than this, so slow
 *   failures cannot stack up
 * @returns {Promise<T>}
 * @throws {GlassesUnavailableError}
 */
export async function requestGlasses(url, { what, read, silenceMs, lastStartMs }) {
  try {
    return await requestWithRetry(Array(TRIES).fill(url), {
      what,
      read,
      silenceMs,
      lastStartMs,
      refuse: (status, cause) => {
        const message = refusal(status)
        return message && new GlassesUnavailableError(message, { recoverable: false, cause })
      },
    })
  } catch (error) {
    if (error instanceof GlassesUnavailableError) throw error
    throw new GlassesUnavailableError('We couldn’t load these glasses. Please try again.', { recoverable: true, cause: error })
  }
}
