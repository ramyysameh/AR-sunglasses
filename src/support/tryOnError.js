import { FAILURE_REASONS } from './failureReport.js'

/**
 * A failure the shopper is told about, in words meant for them. Whatever the
 * browser or a library said stays in `cause`, for the console.
 */
export class TryOnError extends Error {
  /**
   * @param {string} reason machine-readable, counted by the app (see failureReport.js)
   * @param {string} message
   * @param {{ recoverable?: boolean, cause?: unknown }} [options]
   */
  constructor(reason, message, { recoverable = true, cause } = {}) {
    super(message)
    this.name = 'TryOnError'
    this.reason = reason
    this.recoverable = recoverable
    this.cause = cause
  }
}

/**
 * The browser would not start the graphics the try-on needs. It has them
 * (capabilities.js checked), so it is most likely short of them right now.
 * @param {unknown} cause
 */
export function graphicsError(cause) {
  return new TryOnError(
    'start-failed',
    'The try-on couldn’t start on this device. Close other tabs and apps, then try again.',
    { cause },
  )
}

/**
 * The error to show for whatever ended the try-on. Only our own errors, known
 * by their reason, carry words meant for shoppers; anything else is a browser's
 * or a library's own text, and stays in `cause`.
 * @param {any} error
 * @returns {Error & { reason: string, recoverable: boolean }}
 */
export function toShopperError(error) {
  if (FAILURE_REASONS.has(error?.reason)) return error
  return new TryOnError('start-failed', 'The try-on couldn’t start. Please try again.', { cause: error })
}
