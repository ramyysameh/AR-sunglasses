// The numbers merchants read come from one SQL query, so it runs here on a
// real (in-memory) Postgres. Never a shared database.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { summarize } from '../app/tryonAnalytics.server.js'

const SHOP = 'stats.myshopify.com'
const NOW = new Date('2026-12-26T12:00:00Z')
let pg
let prisma

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(`CREATE TABLE "TryonVisitorDay" (
    "id" serial PRIMARY KEY, "shop" TEXT NOT NULL, "day" DATE NOT NULL, "visitor" TEXT NOT NULL,
    "viewedAt" TIMESTAMP(3), "triedAt" TIMESTAMP(3), "cartAt" TIMESTAMP(3), "boughtAt" TIMESTAMP(3))`)
  prisma = {
    // Prisma's tagged template, as numbered parameters.
    $queryRaw: async (strings, ...values) => (await pg.query(strings.reduce((sql, part, i) => `${sql}$${i}${part}`), values)).rows,
  }
}, 30_000)
afterAll(() => pg?.close())
beforeEach(() => pg.exec('TRUNCATE "TryonVisitorDay"'))

const add = (visitor, day, { viewed, tried, cart, bought } = {}, shop = SHOP) => pg.query(
  'INSERT INTO "TryonVisitorDay" ("shop","day","visitor","viewedAt","triedAt","cartAt","boughtAt") VALUES ($1,$2,$3,$4,$5,$6,$7)',
  [shop, day, visitor, ...[viewed, tried, cart, bought].map((time) => (time ? `${day}T${time}:00` : null))],
)
const totals = (days = 30) => summarize(prisma, { shop: SHOP, days, now: NOW })

describe('summarize', () => {
  it('is all zeros for a store with no visitors', async () => {
    expect(await totals()).toEqual({
      used: { visitors: 0, carts: 0, purchases: 0 }, notUsed: { visitors: 0, carts: 0, purchases: 0 },
    })
  })

  it('puts each visitor in one group and counts what followed', async () => {
    await add('a', '2026-12-20', { viewed: '10:00', tried: '10:01', cart: '10:05', bought: '10:10' })
    await add('b', '2026-12-20', { viewed: '10:00', tried: '10:01' })
    await add('c', '2026-12-20', { viewed: '10:00', cart: '10:05' })
    await add('d', '2026-12-20', { viewed: '10:00' })
    await add('e', '2026-12-20', { viewed: '10:00', bought: '11:00' })
    expect(await totals()).toEqual({
      used: { visitors: 2, carts: 1, purchases: 1 }, notUsed: { visitors: 3, carts: 1, purchases: 1 },
    })
  })

  it('does not credit try-on with what happened before it', async () => {
    await add('a', '2026-12-20', { viewed: '10:00', cart: '10:01', bought: '10:02', tried: '10:30' })
    expect((await totals()).used).toEqual({ visitors: 1, carts: 0, purchases: 0 })
  })

  it('joins a visitor across days into one person', async () => {
    await add('a', '2026-12-18', { viewed: '10:00' })
    await add('a', '2026-12-20', { viewed: '10:00', tried: '10:01' })
    await add('a', '2026-12-22', { bought: '09:00' })
    expect(await totals()).toEqual({
      used: { visitors: 1, carts: 0, purchases: 1 }, notUsed: { visitors: 0, carts: 0, purchases: 0 },
    })
  })

  it('counts only the asked days and only this store', async () => {
    await add('old', '2026-11-20', { viewed: '10:00' })
    await add('edge', '2026-11-27', { viewed: '10:00' })
    await add('x', '2026-12-20', { viewed: '10:00' }, 'other.myshopify.com')
    expect((await totals(30)).notUsed.visitors).toBe(1)
    expect((await totals(90)).notUsed.visitors).toBe(2)
  })

  it('leaves out visitors from before counting (re)started', async () => {
    await add('before', '2026-12-18', { viewed: '10:00' })
    await add('after', '2026-12-20', { viewed: '10:00' })
    const since = new Date('2026-12-20T09:00:00Z')
    expect((await summarize(prisma, { shop: SHOP, days: 30, since, now: NOW })).notUsed.visitors).toBe(1)
    expect((await summarize(prisma, { shop: SHOP, days: 7, since: new Date('2026-01-01'), now: NOW })).notUsed.visitors).toBe(1)
  })

  it('leaves out a purchase whose product page view is outside the period', async () => {
    await add('a', '2026-12-20', { bought: '10:00' })
    expect(await totals()).toEqual({
      used: { visitors: 0, carts: 0, purchases: 0 }, notUsed: { visitors: 0, carts: 0, purchases: 0 },
    })
  })
})
