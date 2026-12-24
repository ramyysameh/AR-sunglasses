import { requestGlasses } from '../support/glassesRequest.js'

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

/** @param {Response} response @param {() => void} heard */
async function readBytes(response, heard) {
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    heard()
    chunks.push(value)
    size += value.length
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes.buffer
}
