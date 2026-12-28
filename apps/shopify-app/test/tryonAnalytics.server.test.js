import { describe, it, expect, beforeEach } from 'vitest'
import { createFakePrisma } from './helpers/fakePrisma.js'
import {
  EVENTS, KEEP_DAYS, MAX_VISITORS_PER_DAY, cleanupVisitorDays, pixelKey, productClicks, recordVisit, validPixelKey, visitorId,
} from '../app/tryonAnalytics.server.js'

const SHOP = 'stats.myshopify.com'
const SECRET = 'test-secret'
const at = (iso) => new Date(iso)
const gid = (n) => `gid://shopify/Product/${n}`

let prisma
const visit = (event, now, over = {}) =>
  recordVisit(prisma, { shop: SHOP, event, visitor: 'v1', productIds: [gid(1)], now: at(now), ...over })
const rows = () => prisma.tryonVisitorDay.rows

beforeEach(() => {
  prisma = createFakePrisma()
  prisma.productMapping = {
    findMany: async ({ where }) => [gid(1), gid(2)].filter((id) => where.productId.in.includes(id)).map((productId) => ({ productId })),
  }
})

describe('keys', () => {
  it('gives each store its own key and refuses another store key', () => {
    const key = pixelKey(SHOP, SECRET)
    expect(key).toMatch(/^[0-9a-f]{32}$/)
    expect(validPixelKey(SHOP, key, SECRET)).toBe(true)
    expect(validPixelKey('other.myshopify.com', key, SECRET)).toBe(false)
    for (const bad of [undefined, null, '', 'x', 12, {}]) expect(validPixelKey(SHOP, bad, SECRET)).toBe(false)
  })
  it('never works without a secret', () => {
    expect(() => pixelKey(SHOP, '')).toThrow()
    expect(validPixelKey(SHOP, 'abc', '')).toBe(false)
  })
  it('turns a browser id into a one-way id that differs per store', () => {
    const id = visitorId(SHOP, 'client-1', SECRET)
    expect(id).not.toContain('client-1')
    expect(visitorId(SHOP, 'client-1', SECRET)).toBe(id)
    expect(visitorId('other.myshopify.com', 'client-1', SECRET)).not.toBe(id)
    expect(visitorId(SHOP, 'client-1', 'another-secret')).not.toBe(id)
  })
})

describe('recordVisit', () => {
  it('knows four things a visitor can do', () => {
    expect([...EVENTS]).toEqual(['shown', 'opened', 'cart', 'purchase'])
  })

  it('keeps one row per visitor and day, with the first view and first opening', async () => {
    expect(await visit('shown', '2026-12-26T10:00:00Z')).toMatchObject({ recorded: true, first: true })
    expect(await visit('shown', '2026-12-26T11:00:00Z')).toMatchObject({ recorded: true, first: false })
    await visit('opened', '2026-12-26T12:00:00Z')
    await visit('opened', '2026-12-26T13:00:00Z')
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ viewedAt: at('2026-12-26T10:00:00Z'), triedAt: at('2026-12-26T12:00:00Z'), cartAt: null })
  })

  it('keeps the latest cart and purchase, so one after trying on is not hidden by one before', async () => {
    await visit('shown', '2026-12-26T10:00:00Z')
    await visit('cart', '2026-12-26T10:05:00Z')
    await visit('opened', '2026-12-26T10:10:00Z')
    await visit('cart', '2026-12-26T10:15:00Z')
    expect(rows()[0].cartAt).toEqual(at('2026-12-26T10:15:00Z'))
  })

  it('counts an opening as having seen the product page, even when that event was lost', async () => {
    await visit('opened', '2026-12-26T10:00:00Z')
    expect(rows()[0].viewedAt).toEqual(at('2026-12-26T10:00:00Z'))
  })

  it('links a purchase on a later day to the same visitor', async () => {
    await visit('opened', '2026-12-26T10:00:00Z')
    expect(await visit('purchase', '2026-12-28T10:00:00Z')).toMatchObject({ recorded: true, first: true, afterTryon: true })
    expect(rows()).toHaveLength(2)
  })

  it('says when a purchase did not follow a try-on', async () => {
    await visit('shown', '2026-12-26T10:00:00Z')
    expect(await visit('purchase', '2026-12-26T11:00:00Z')).toMatchObject({ recorded: true, afterTryon: false })
  })

  it('stores nothing about somebody who never saw a try-on product page', async () => {
    expect(await visit('cart', '2026-12-26T10:00:00Z')).toMatchObject({ recorded: false })
    expect(await visit('purchase', '2026-12-26T10:00:00Z')).toMatchObject({ recorded: false })
    expect(rows()).toHaveLength(0)
  })

  it('ignores products without try-on, and finds the ones with it in a mixed order', async () => {
    expect(await visit('shown', '2026-12-26T10:00:00Z', { productIds: [gid(9)] })).toMatchObject({ recorded: false })
    await visit('shown', '2026-12-26T10:00:00Z')
    expect(await visit('purchase', '2026-12-26T11:00:00Z', { productIds: [gid(9), gid(2)] })).toMatchObject({ recorded: true, productId: gid(2) })
  })

  it('keeps visitors and stores apart', async () => {
    await visit('shown', '2026-12-26T10:00:00Z')
    await visit('shown', '2026-12-26T10:00:00Z', { visitor: 'v2' })
    await visit('shown', '2026-12-26T10:00:00Z', { shop: 'other.myshopify.com' })
    expect(rows()).toHaveLength(3)
  })

  it('stops adding visitors at a daily ceiling, so invented ones cannot fill the table', async () => {
    const day = at('2026-12-26T00:00:00Z')
    prisma.tryonVisitorDay.count = async () => MAX_VISITORS_PER_DAY
    expect(await visit('shown', '2026-12-26T10:00:00Z')).toMatchObject({ recorded: false })
    expect(rows().filter((row) => row.day.getTime() === day.getTime())).toHaveLength(0)
  })

  it('survives the same event arriving twice at once', async () => {
    const results = await Promise.all([visit('opened', '2026-12-26T10:00:00Z'), visit('opened', '2026-12-26T10:00:00Z')])
    expect(rows()).toHaveLength(1)
    expect(results.filter((result) => result.first)).toHaveLength(1)
  })
})

describe('clicks per product', () => {
  const clicks = (over = {}) => productClicks(prisma, { shop: SHOP, days: 30, now: at('2026-12-26T12:00:00Z'), ...over })

  it('counts every click, also repeated ones by the same visitor, most clicked first', async () => {
    await visit('opened', '2026-12-20T10:00:00Z', { productIds: [gid(1)] })
    for (const minute of ['01', '02', '03']) await visit('opened', `2026-12-26T10:${minute}:00Z`, { productIds: [gid(2)] })
    await visit('opened', '2026-12-26T11:00:00Z', { visitor: 'v2', productIds: [gid(1)] })
    expect(await clicks()).toEqual([{ productId: gid(2), clicks: 3 }, { productId: gid(1), clicks: 2 }])
  })

  it('counts clicks only: not views, carts or purchases, and nothing for a product without try-on', async () => {
    for (const event of ['shown', 'cart', 'purchase']) await visit(event, '2026-12-26T10:00:00Z')
    await visit('opened', '2026-12-26T10:00:00Z', { productIds: [gid(9)] })
    expect(await clicks()).toEqual([])
  })

  it('stays inside the period, after the start of counting, and inside the store', async () => {
    await visit('opened', '2026-12-10T10:00:00Z')
    await visit('opened', '2026-12-25T10:00:00Z')
    await visit('opened', '2026-12-25T10:00:00Z', { shop: 'other.myshopify.com' })
    expect(await clicks()).toEqual([{ productId: gid(1), clicks: 2 }])
    expect(await clicks({ days: 7 })).toEqual([{ productId: gid(1), clicks: 1 }])
    expect(await clicks({ since: at('2026-12-20T15:00:00Z') })).toEqual([{ productId: gid(1), clicks: 1 }])
  })

  it('keeps the visitor record when the click cannot be saved', async () => {
    prisma.tryonProductDay.upsert = async () => { throw new Error('db down') }
    await expect(visit('opened', '2026-12-26T10:00:00Z')).rejects.toThrow('db down')
    expect(rows()[0].triedAt).toEqual(at('2026-12-26T10:00:00Z'))
  })

  it('stores no visitor with a click', async () => {
    await visit('opened', '2026-12-26T10:00:00Z')
    expect(JSON.stringify(prisma.tryonProductDay.rows)).not.toContain('v1')
  })
})

describe('cleanupVisitorDays', () => {
  it('deletes rows past the promised age and keeps the rest', async () => {
    await visit('shown', '2026-09-01T10:00:00Z')
    await visit('shown', '2026-12-20T10:00:00Z')
    expect(KEEP_DAYS).toBe(90)
    await visit('opened', '2026-09-01T10:00:00Z')
    await visit('opened', '2026-12-20T10:00:00Z')
    expect(await cleanupVisitorDays(prisma, at('2026-12-26T00:30:00Z'))).toBe(1)
    expect(rows()).toHaveLength(1)
    expect(prisma.tryonProductDay.rows).toHaveLength(1)
  })
})
