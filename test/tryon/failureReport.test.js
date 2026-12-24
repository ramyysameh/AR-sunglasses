import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFailureReporter, FAILURE_REASONS } from '../../src/support/failureReport.js'
import { TRYON_FAILURE_REASONS } from '../../apps/shopify-app/app/tryonFailures.server.js'

const sent = () => navigator.sendBeacon.mock.calls.map(([url, body]) => [url, JSON.parse(body)])

beforeEach(() => { vi.stubGlobal('navigator', { sendBeacon: vi.fn(() => true) }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('failure reports', () => {
  it('say which store and what went wrong, and nothing else', () => {
    createFailureReporter({ shop: 'a.myshopify.com' })('camera-lost')
    expect(sent()).toEqual([['/api/tryon-failure', { shop: 'a.myshopify.com', reason: 'camera-lost' }]])
  })

  it('count a page once per reason, however often the shopper tries again', () => {
    const report = createFailureReporter({ shop: 'a.myshopify.com' })
    report('camera-busy')
    report('camera-busy')
    report('tracker-download')
    expect(sent()).toHaveLength(2)
  })

  it('file anything without a known reason as a failed start', () => {
    const report = createFailureReporter({ shop: 'a.myshopify.com' })
    report(undefined)
    report('something new')
    expect(sent().map(([, body]) => body.reason)).toEqual(['start-failed'])
  })

  it('leave out the merchant’s own preview, and pages with no store', () => {
    createFailureReporter({ shop: 'a.myshopify.com', src: 'preview' })('camera-lost')
    createFailureReporter({})('camera-lost')
    expect(sent()).toEqual([])
  })

  it('never break the page', () => {
    vi.stubGlobal('navigator', {})
    expect(() => createFailureReporter({ shop: 'a.myshopify.com' })('camera-lost')).not.toThrow()
  })

  it('use exactly the reasons the server accepts', () => {
    expect([...FAILURE_REASONS].sort()).toEqual([...TRYON_FAILURE_REASONS].sort())
  })
})
