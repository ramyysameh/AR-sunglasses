import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ settings: null, servable: true, record: vi.fn(), send: vi.fn() }))
vi.mock('../app/db.server.js', () => ({ default: {} }))
vi.mock('../app/billing.server.js', () => ({ getShopSubscription: async () => ({}), hasFreeAccess: () => false, isServable: () => h.servable }))
vi.mock('../app/analyticsSettings.server.js', () => ({ readSettings: async () => h.settings }))
vi.mock('../app/appEvents.server.js', () => ({ sendTryonEvent: (...a) => h.send(...a) }))
vi.mock('../app/tryonAnalytics.server.js', async (original) => ({ ...(await original()), recordVisit: (...a) => h.record(...a) }))
vi.stubEnv('SHOPIFY_API_SECRET', 'test-secret')

const { action } = await import('../app/routes/api.tryon-events.jsx')
const { pixelKey, visitorId } = await import('../app/tryonAnalytics.server.js')

const SHOP = 'stats.myshopify.com'
const good = () => ({ shop: SHOP, key: pixelKey(SHOP), event: 'opened', clientId: 'client-1', productIds: ['42'] })
const CRAWLER = 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)'
const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 355.0.0.0 (iPhone14,5; iOS 18_1; en_US)'
const post = (body, headers = {}) => action({ request: new Request('https://app.test/api/tryon-events', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }) })

beforeEach(() => {
  h.settings = { analyticsSince: new Date(), shopGid: 'gid://shopify/Shop/7' }
  h.servable = true
  h.record.mockReset().mockResolvedValue({ recorded: true, first: true, productId: 'gid://shopify/Product/42' })
  h.send.mockReset().mockResolvedValue(true)
})

describe('POST /api/tryon-events', () => {
  it('records a genuine report without ever passing on the browser id', async () => {
    const res = await post(good())
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(h.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      shop: SHOP, event: 'opened', visitor: visitorId(SHOP, 'client-1'), productIds: ['gid://shopify/Product/42'],
    }))
    expect(JSON.stringify(h.record.mock.calls)).not.toContain('client-1')
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ shopGid: 'gid://shopify/Shop/7', event: 'opened' }))
  })

  it.each([
    ['no key', { key: undefined }],
    ['another store key', { shop: 'other.myshopify.com' }],
    ['an unknown event', { event: 'login' }],
    ['no browser id', { clientId: '' }],
    ['a huge browser id', { clientId: 'x'.repeat(300) }],
    ['products that are not a list', { productIds: '42' }],
  ])('ignores a report with %s, giving the same answer', async (_case, over) => {
    expect((await post({ ...good(), ...over })).status).toBe(204)
    expect(h.record).not.toHaveBeenCalled()
  })

  it('ignores broken and oversized bodies', async () => {
    for (const body of ['', 'null', '{', 'x'.repeat(5000)]) expect((await post(body)).status).toBe(204)
    expect(h.record).not.toHaveBeenCalled()
  })

  it('drops ids that are not product numbers', async () => {
    await post({ ...good(), productIds: ['42', '42', "1' OR 1=1", null, 7] })
    expect(h.record.mock.calls[0][1].productIds).toEqual(['gid://shopify/Product/42', 'gid://shopify/Product/7'])
  })

  it('leaves crawlers out, but counts a shopper inside Instagram', async () => {
    const res = await post(good(), { 'user-agent': CRAWLER })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(h.record).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
    await post(good(), { 'user-agent': INSTAGRAM })
    expect(h.record).toHaveBeenCalledTimes(1)
  })

  it('counts nothing for a store that has analytics off or no plan', async () => {
    h.settings = { analyticsSince: null }
    await post(good())
    h.settings = { analyticsSince: new Date() }
    h.servable = false
    await post(good())
    expect(h.record).not.toHaveBeenCalled()
  })

  it('tells Shopify Analytics once a day, and of a purchase only after try-on', async () => {
    h.record.mockResolvedValue({ recorded: true, first: false })
    await post(good())
    h.record.mockResolvedValue({ recorded: true, first: true, afterTryon: false })
    await post({ ...good(), event: 'purchase' })
    expect(h.send).not.toHaveBeenCalled()
    h.record.mockResolvedValue({ recorded: true, first: true, afterTryon: true, productId: 'gid://shopify/Product/42' })
    await post({ ...good(), event: 'purchase' })
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('answers the same when the database is down', async () => {
    h.record.mockRejectedValue(new Error('db down'))
    expect((await post(good())).status).toBe(204)
  })
})
