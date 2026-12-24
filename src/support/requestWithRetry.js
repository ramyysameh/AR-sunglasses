/** Waits before the second and third tries. */
const RETRY_DELAYS_MS = [500, 1500]

/** Marks an answer that no further try can change. */
class FinalAnswer {
  constructor(error) {
    this.error = error
  }
}

async function requestOnce(url, { what, read, silenceMs, refuse }) {
  const controller = new AbortController()
  let timer
  const heard = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), silenceMs)
  }
  heard()
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) {
      const cause = new Error(`${what} request failed with status ${response.status}`)
      const final = refuse?.(response.status, cause)
      throw final ? new FinalAnswer(final) : cause
    }
    return await read(response, heard)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Requests something the try-on needs, riding out brief failures.
 * @template T
 * @param {string[]} urls one address per try, in order; repeat one to try it again
 * @param {object} options
 * @param {string} options.what names the request in the console
 * @param {(response: Response, heard: () => void) => Promise<T>} options.read
 *   Reads the answer; throwing counts as a failed try. Calling `heard` restarts
 *   the `silenceMs` clock.
 * @param {number} options.silenceMs one try is abandoned after this long
 * @param {number} options.lastStartMs no try starts later than this, so slow
 *   failures cannot stack up
 * @param {(status: number, cause: Error) => Error | null} [options.refuse]
 *   Returns the error to stop with when a status is a definite "no".
 * @returns {Promise<T>}
 */
export async function requestWithRetry(urls, options) {
  const started = Date.now()
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestOnce(urls[attempt], options)
    } catch (error) {
      if (error instanceof FinalAnswer) throw error.error
      console.warn(`${options.what} request ${attempt + 1} failed:`, error)
      const delay = RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS.at(-1)
      if (attempt + 1 >= urls.length || Date.now() - started + delay > options.lastStartMs) throw error
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

/**
 * Reads a whole body, reporting every piece so a slow download that is still
 * arriving is not cut off.
 * @param {Response} response @param {() => void} heard
 * @returns {Promise<ArrayBuffer>}
 */
export async function readBytes(response, heard) {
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
