import { describe, it, expect, vi } from 'vitest'
import { recordTryonPageVisit, tryonPageVisits30d } from '../app/tryonPageVisits.server.js'

const NOW = new Date('2026-12-23T15:42:10.000Z')

function mockPrisma(overrides = {}) {
  return {
    tryonPageVisit: {
      upsert: vi.fn().mockResolvedValue({}),
      groupBy: vi.fn().mockResolvedValue([]),
      ...overrides,
    },
  }
}

describe('recordTryonPageVisit', () => {
  it('upserts on shop_day_source with the UTC midnight and an increment', async () => {
    const prisma = mockPrisma()
    await recordTryonPageVisit(prisma, { shop: 'a.myshopify.com', source: 'page', now: NOW })
    expect(prisma.tryonPageVisit.upsert).toHaveBeenCalledTimes(1)
    const arg = prisma.tryonPageVisit.upsert.mock.calls[0][0]
    const day = new Date('2026-12-23T00:00:00.000Z')
    expect(arg.where).toEqual({ shop_day_source: { shop: 'a.myshopify.com', day, source: 'page' } })
    expect(arg.create).toEqual({ shop: 'a.myshopify.com', day, source: 'page', count: 1 })
    expect(arg.update).toEqual({ count: { increment: 1 } })
  })

  it('resolves when upsert rejects', async () => {
    const prisma = mockPrisma({ upsert: vi.fn().mockRejectedValue(new Error('db down')) })
    await expect(
      recordTryonPageVisit(prisma, { shop: 'a.myshopify.com', source: 'page', now: NOW }),
    ).resolves.toBeUndefined()
  })

  it('resolves within 400 ms when upsert never settles', async () => {
    const prisma = mockPrisma({ upsert: vi.fn(() => new Promise(() => {})) })
    const t0 = Date.now()
    await recordTryonPageVisit(prisma, { shop: 'a.myshopify.com', source: 'page', now: NOW, timeoutMs: 300 })
    expect(Date.now() - t0).toBeLessThan(400)
  })

  it('resolves when upsert throws synchronously', async () => {
    const prisma = mockPrisma({ upsert: vi.fn(() => { throw new Error('boom') }) })
    await expect(
      recordTryonPageVisit(prisma, { shop: 'a.myshopify.com', source: 'page', now: NOW }),
    ).resolves.toBeUndefined()
  })
})

describe('tryonPageVisits30d', () => {
  it('sums groupBy rows from now-29 days (UTC midnight) into total and bySource', async () => {
    const prisma = mockPrisma({
      groupBy: vi.fn().mockResolvedValue([
        { source: 'qr', _sum: { count: 4 } },
        { source: 'link', _sum: { count: 6 } },
      ]),
    })
    const out = await tryonPageVisits30d(prisma, 'a.myshopify.com', NOW)
    expect(out).toEqual({ total: 10, bySource: { qr: 4, link: 6 } })
    const arg = prisma.tryonPageVisit.groupBy.mock.calls[0][0]
    expect(arg.by).toEqual(['source'])
    expect(arg.where).toEqual({
      shop: 'a.myshopify.com',
      day: { gte: new Date('2026-11-24T00:00:00.000Z') },
    })
    expect(arg._sum).toEqual({ count: true })
  })

  it('returns zeros when the query rejects', async () => {
    const prisma = mockPrisma({ groupBy: vi.fn().mockRejectedValue(new Error('x')) })
    expect(await tryonPageVisits30d(prisma, 'a.myshopify.com', NOW)).toEqual({ total: 0, bySource: {} })
  })
})
