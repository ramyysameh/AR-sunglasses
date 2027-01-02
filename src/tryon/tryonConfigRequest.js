import { requestGlasses } from '../support/glassesRequest.js'

function isValidPayload(payload) {
  const fit = payload?.fitMetadata
  return Boolean(payload?.modelUrl && fit && Number.isFinite(fit.frameWidthMeters) &&
    fit.bridgeAnchor && fit.leftHinge && fit.rightHinge)
}

/**
 * Requests a product's try-on config.
 * @param {string} url
 * @returns {Promise<{ modelUrl: string, fitMetadata: object, sizeMultiplier?: number, frameWidthMm?: number }>}
 * @throws {import('../support/glassesRequest.js').GlassesUnavailableError}
 */
export function fetchTryonConfig(url) {
  return requestGlasses(url, {
    what: 'try-on config',
    // Above the 10 s after which the app itself answers 503.
    silenceMs: 12_000,
    lastStartMs: 15_000,
    read: async (response) => {
      const payload = await response.json()
      if (!isValidPayload(payload)) throw new Error('invalid try-on config payload')
      return payload
    },
  })
}
