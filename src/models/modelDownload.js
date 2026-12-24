import { requestGlasses } from '../support/glassesRequest.js'
import { readBytes } from '../support/requestWithRetry.js'

/**
 * Downloads a glasses model. Separate from GlassesModelLoader.load() so it can
 * start before the renderer that load() needs exists. See
 * MediaPipeThreeProvider.init.
 * @param {string} url
 * @returns {Promise<ArrayBuffer>}
 * @throws {import('../support/glassesRequest.js').GlassesUnavailableError}
 */
export function fetchModelBytes(url) {
  return requestGlasses(url, {
    what: 'glasses model',
    // Silence, not total time: several MB on a slow phone may take a minute,
    // and that is fine for as long as it keeps arriving.
    silenceMs: 20_000,
    lastStartMs: 30_000,
    read: readBytes,
  })
}
