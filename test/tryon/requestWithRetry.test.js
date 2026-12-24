import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestWithRetry } from '../../src/support/requestWithRetry.js'

const ok = (value) => ({ ok: true, status: 200, value })
const read = async (response) => response.value
let request

async function settle(urls, options = {}) {
  const outcome = requestWithRetry(urls, { what: 'thing', read, silenceMs: 10_000, lastStartMs: 60_000, ...options })
    .then((value) => ({ value }), (error) => ({ error }))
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

describe('requestWithRetry', () => {
  it('asks each address in turn until one answers', async () => {
    request.mockResolvedValueOnce({ ok: false, status: 404 }).mockResolvedValueOnce(ok('from b'))
    expect((await settle(['/a', '/b'])).value).toBe('from b')
    expect(request.mock.calls.map(([url]) => url)).toEqual(['/a', '/b'])
  })

  it('moves on from an address that never answers', async () => {
    request.mockImplementationOnce((_, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    })).mockResolvedValueOnce(ok('from b'))
    expect((await settle(['/a', '/b'])).value).toBe('from b')
  })

  it('throws the last failure when no address answers', async () => {
    request.mockResolvedValue({ ok: false, status: 503 })
    const { error } = await settle(['/a', '/a', '/b'])
    expect(error.message).toBe('thing request failed with status 503')
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('stops at once when the answer is final', async () => {
    request.mockResolvedValue({ ok: false, status: 402 })
    const refused = new Error('no plan')
    const { error } = await settle(['/a', '/a'], { refuse: (status) => (status === 402 ? refused : null) })
    expect(error).toBe(refused)
    expect(request).toHaveBeenCalledTimes(1)
  })
})
