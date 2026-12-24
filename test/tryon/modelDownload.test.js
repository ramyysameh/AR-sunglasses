import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchModelBytes } from '../../src/models/modelDownload.js'

const refuse = (status) => ({ status, ok: false })

/** A 200 whose body arrives as `chunks`, `gapMs` apart; 'drop' cuts the connection, 'hang' goes silent. */
function body(chunks, { gapMs = 0, signal } = {}) {
  let i = 0
  return {
    status: 200,
    ok: true,
    body: {
      getReader: () => ({
        read: () => new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
          const chunk = chunks[i++]
          if (chunk === 'hang') return
          setTimeout(() => {
            if (chunk === 'drop') reject(new TypeError('network error'))
            else resolve(chunk ? { done: false, value: Uint8Array.from(chunk) } : { done: true })
          }, gapMs)
        }),
      }),
    },
  }
}

let request

async function settle() {
  const started = Date.now()
  const outcome = fetchModelBytes('/models/a.glb').then(
    (value) => ({ value, ms: Date.now() - started }),
    (error) => ({ error, ms: Date.now() - started }),
  )
  await vi.runAllTimersAsync()
  return outcome
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  request = vi.fn()
  vi.stubGlobal('fetch', request)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('fetchModelBytes', () => {
  it('returns the whole file from one request', async () => {
    request.mockResolvedValue(body([[1, 2], [3]]))
    const { value } = await settle()
    expect(value).toBeInstanceOf(ArrayBuffer)
    expect([...new Uint8Array(value)]).toEqual([1, 2, 3])
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('recovers from a server error', async () => {
    request.mockResolvedValueOnce(refuse(500)).mockResolvedValueOnce(body([[1]]))
    expect((await settle()).value.byteLength).toBe(1)
  })

  it('starts over when the connection drops part-way, keeping none of the partial file', async () => {
    request.mockResolvedValueOnce(body([[9, 9], 'drop'])).mockResolvedValueOnce(body([[1, 2]]))
    expect([...new Uint8Array((await settle()).value)]).toEqual([1, 2])
  })

  it('does not cut off a slow download that is still arriving', async () => {
    request.mockResolvedValue(body(Array.from({ length: 12 }, () => [1]), { gapMs: 10_000 }))
    const { value, ms } = await settle()
    expect(value.byteLength).toBe(12)
    expect(ms).toBeGreaterThan(100_000)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('gives up on a download that has gone silent', async () => {
    request.mockImplementation(async (_, { signal }) => body([[1], 'hang'], { signal }))
    const { error, ms } = await settle()
    expect(error.recoverable).toBe(true)
    expect(ms).toBeLessThan(45_000)
  })

  it('gives up after three tries with an error the shopper can retry', async () => {
    request.mockImplementation(async () => refuse(500))
    const { error } = await settle()
    expect(request).toHaveBeenCalledTimes(3)
    expect(error.recoverable).toBe(true)
    expect(error.message).toBe('We couldn’t load these glasses. Please try again.')
  })

  it('takes a missing file as final', async () => {
    request.mockResolvedValue(refuse(404))
    const { error } = await settle()
    expect(request).toHaveBeenCalledTimes(1)
    expect(error.recoverable).toBe(false)
    expect(error.message).toMatch(/isn’t available for this product/)
  })
})
