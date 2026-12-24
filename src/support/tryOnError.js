/**
 * A failure the shopper is told about, in words meant for them. Whatever the
 * browser or a library said stays in `cause`, for the console.
 */
export class TryOnError extends Error {
  /**
   * @param {string} reason machine-readable, counted by the app (see healthEvents.js)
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
