/**
 * Everything the app counts when a try-on goes wrong. Must match
 * TRYON_FAILURE_REASONS in apps/shopify-app/app/tryonFailures.server.js.
 */
export const FAILURE_REASONS = new Set([
  // The browser cannot run the try-on (capabilities.js).
  'no-window', 'insecure-context', 'no-getusermedia', 'no-webgl',
  // The camera did not start, or stopped.
  'permission-denied', 'no-camera', 'camera-busy', 'camera-error', 'camera-silent', 'camera-lost',
  // The face tracker did not arrive, or stopped.
  'tracker-download', 'tracker-lost',
  // The glasses could not be had: refused by the app, or not delivered.
  'glasses-refused', 'glasses-failed',
  // Anything else that ended the start.
  'start-failed',
  // Something stopped and was started again; the shopper only had to wait.
  'recovered-camera', 'recovered-tracker',
])

/**
 * Returns a function that tells the app a try-on failed: the store and the
 * reason, nothing about the shopper or their device. Each reason is sent once
 * per page, so the totals count affected visits rather than taps on "Try again".
 * @param {{ shop?: string, src?: string }} page
 * @returns {(reason?: string) => void}
 */
export function createFailureReporter({ shop, src }) {
  const sent = new Set()
  return (reason) => {
    const known = FAILURE_REASONS.has(reason) ? reason : 'start-failed'
    if (!shop || src === 'preview' || sent.has(known)) return
    sent.add(known)
    try {
      navigator.sendBeacon('/api/tryon-failure', JSON.stringify({ shop, reason: known }))
    } catch (error) {
      console.warn('Could not report the failure:', error)
    }
  }
}
