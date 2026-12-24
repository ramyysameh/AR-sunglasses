import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchTryonConfig } from '../../src/tryon/tryonConfigRequest.js'

const PAYLOAD = {
  modelUrl: '/models/a.glb',
  sizeMultiplier: 1.05,
  fitMetadata: { frameWidthMeters: 0.145, bridgeAnchor: {}, leftHinge: {}, rightHinge: {} },
}
const answer = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body })

let request

/** Runs the request to its end, however many waits it takes. */
async function settle() {
  const outcome = fetchTryonConfig('/api/tryon-config?x=1').then(
    (value) => ({ value }),
    (error) => ({ error }),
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

describe('fetchTryonConfig', () => {
  it('asks once when the first answer is good', async () => {
    request.mockResolvedValue(answer(200, PAYLOAD))
    expect((await settle()).value).toEqual(PAYLOAD)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('recovers when the database was briefly unavailable', async () => {
    request.mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200, PAYLOAD))
    expect((await settle()).value).toEqual(PAYLOAD)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('recovers from a dropped connection', async () => {
    request.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(answer(200, PAYLOAD))
    expect((await settle()).value).toEqual(PAYLOAD)
  })

  it.each([
    ['503', () => Promise.resolve(answer(503))],
    ['500', () => Promise.resolve(answer(500))],
    ['429', () => Promise.resolve(answer(429))],
    ['no network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a payload with no model', () => Promise.resolve(answer(200, { fitMetadata: {} }))],
    ['null', () => Promise.resolve(answer(200, null))],
  ])('gives up after three tries with an error the shopper can retry: %s', async (_, respond) => {
    request.mockImplementation(respond)
    const { error } = await settle()
    expect(request).toHaveBeenCalledTimes(3)
    expect(error.recoverable).toBe(true)
    expect(error.message).toBe('We couldn’t load these glasses. Please try again.')
  })

  it.each([
    [402, /isn’t available for this store/],
    [404, /isn’t available for this product/],
  ])('takes %i as final: one request, nothing to retry', async (status, message) => {
    request.mockResolvedValue(answer(status))
    const { error } = await settle()
    expect(request).toHaveBeenCalledTimes(1)
    expect(error.recoverable).toBe(false)
    expect(error.message).toMatch(message)
  })

  it('stops waiting for an answer that never comes', async () => {
    request.mockImplementation((_, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    const started = Date.now()
    const { error } = await settle()
    expect(error.recoverable).toBe(true)
    expect(Date.now() - started).toBeLessThanOrEqual(30_000)
  })

  // The server gives up on its own database after 10 s, so three slow failures
  // back to back would hold the shopper on a spinner for over half a minute.
  it('does not start a third slow try', async () => {
    request.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(answer(503)), 10_000)))
    const started = Date.now()
    const { error } = await settle()
    expect(error.recoverable).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
    expect(Date.now() - started).toBeLessThan(25_000)
  })
})
