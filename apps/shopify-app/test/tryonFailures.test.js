import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  tryonFailure: { upsert: vi.fn(), groupBy: vi.fn() },
  shopSubscription: { findUnique: vi.fn() },
}))
vi.mock('../app/db.server', () => ({ default: db }))
vi.mock('../app/billing.server', () => ({
  hasFreeAccess: (shop) => shop === 'comped.myshopify.com',
  isServable: (subscription) => Boolean(subscription?.active),
  getShopSubscription: (prisma, shop) => prisma.shopSubscription.findUnique({ where: { shop } }),
}))

const { recordTryonFailure, tryonFailures } = await import('../app/tryonFailures.server.js')
const { action } = await import('../app/routes/api.tryon-failure.jsx')

const NOW = new Date('2026-12-24T15:42:10.000Z')
const CRAWLER = 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)'
const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 355.0.0.0 (iPhone14,5; iOS 18_1; en_US)'
const post = (body, headers = {}) => action({
  request: new Request('https://app.test/api/tryon-failure', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }),
})
const good = { shop: 'paid.myshopify.com', reason: 'camera-lost' }

beforeEach(() => {
  db.tryonFailure.upsert.mockReset().mockResolvedValue({})
  db.tryonFailure.groupBy.mockReset().mockResolvedValue([])
  db.shopSubscription.findUnique.mockReset().mockResolvedValue({ active: true })
})

describe('recordTryonFailure', () => {
  it('adds one to that store’s count for the UTC day', async () => {
    await recordTryonFailure(db, { ...good, now: NOW })
    const day = new Date('2026-12-24T00:00:00.000Z')
    expect(db.tryonFailure.upsert).toHaveBeenCalledWith({
      where: { shop_day_reason: { shop: good.shop, day, reason: good.reason } },
      create: { shop: good.shop, day, reason: good.reason, count: 1 },
      update: { count: { increment: 1 } },
    })
  })

  it('never throws, and does not wait for a stuck database', async () => {
    db.tryonFailure.upsert.mockRejectedValueOnce(new Error('db down'))
    await expect(recordTryonFailure(db, good)).resolves.toBeUndefined()
    db.tryonFailure.upsert.mockImplementationOnce(() => new Promise(() => {}))
    await expect(recordTryonFailure(db, { ...good, timeoutMs: 20 })).resolves.toBeUndefined()
  })
})

describe('tryonFailures', () => {
  it('lists the last days’ totals per store and reason, largest first', async () => {
    db.tryonFailure.groupBy.mockResolvedValue([
      { shop: 'a.myshopify.com', reason: 'camera-lost', _sum: { count: 2 } },
      { shop: 'b.myshopify.com', reason: 'tracker-download', _sum: { count: 9 } },
    ])
    expect(await tryonFailures(db, { days: 7, now: NOW })).toEqual([
      { shop: 'b.myshopify.com', reason: 'tracker-download', count: 9 },
      { shop: 'a.myshopify.com', reason: 'camera-lost', count: 2 },
    ])
    expect(db.tryonFailure.groupBy.mock.calls[0][0].where).toEqual({ day: { gte: new Date('2026-12-18T00:00:00.000Z') } })
  })
})

describe('POST /api/tryon-failure', () => {
  it('counts a failure in a store that has try-on', async () => {
    expect((await post(good)).status).toBe(204)
    await post({ ...good, shop: 'comped.myshopify.com' })
    expect(db.tryonFailure.upsert).toHaveBeenCalledTimes(2)
  })

  it('ignores anything else, so strangers cannot fill the table', async () => {
    db.shopSubscription.findUnique.mockResolvedValue(null)
    const bad = [good, { ...good, reason: 'made-up' }, { ...good, shop: 'evil.example' }, 'not json', 'null', 'x'.repeat(5000)]
    for (const body of bad) expect((await post(body)).status).toBe(204)
    expect(db.tryonFailure.upsert).not.toHaveBeenCalled()
  })

  it('leaves crawlers out, but counts a shopper inside Instagram', async () => {
    expect((await post(good, { 'user-agent': CRAWLER })).status).toBe(204)
    expect(db.tryonFailure.upsert).not.toHaveBeenCalled()
    await post(good, { 'user-agent': INSTAGRAM })
    expect(db.tryonFailure.upsert).toHaveBeenCalledTimes(1)
  })

  it('answers 204 even when the database is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.shopSubscription.findUnique.mockRejectedValue(new Error('db down'))
    expect((await post(good)).status).toBe(204)
  })
})
