import { createHmac, timingSafeEqual } from 'node:crypto'
import { DAY_MS, utcMidnight } from './dailyCounts.server.js'

/**
 * Try-on analytics: what visitors do after trying on
 * (docs/superpowers/specs/2026-12-26-bulk-create-and-tryon-analytics-design.md).
 *
 * One TryonVisitorDay row per visitor and day, holding times only, and one
 * TryonProductDay row per product and day, counting clicks. Off unless
 * the merchant switched it on (analyticsSettings.server.js), and Shopify runs
 * the pixel that feeds it only for visitors whose consent allows analytics.
 */

// shown = a product page showed the try-on button; opened = try-on was opened.
export const EVENTS = new Set(['shown', 'opened', 'cart', 'purchase'])
export const KEEP_DAYS = 90
export const PERIODS = [7, 30, 90]
// The endpoint is public and the store key is readable on the storefront, so
// someone could invent visitors. Real eyewear stores are far below this.
export const MAX_VISITORS_PER_DAY = 50_000

// Read at call time: tests and the build run without it.
// eslint-disable-next-line no-undef
const appSecret = () => process.env.SHOPIFY_API_SECRET ?? ''

function keyed(secret, text) {
  if (!secret) throw new Error('SHOPIFY_API_SECRET is not set')
  return createHmac('sha256', secret).update(text).digest('hex').slice(0, 32)
}

/** The key a store's pixel sends along. Ties a report to the store it is about. */
export const pixelKey = (shop, secret = appSecret()) => keyed(secret, `tryon-pixel:${shop}`)

export function validPixelKey(shop, key, secret = appSecret()) {
  if (!secret || typeof key !== 'string') return false
  const expected = Buffer.from(pixelKey(shop, secret))
  const got = Buffer.from(key)
  return got.length === expected.length && timingSafeEqual(got, expected)
}

/** Shopify's browser id, one-way and different per store: rows cannot be matched across stores. */
export const visitorId = (shop, clientId, secret = appSecret()) => keyed(secret, `tryon-visitor:${shop}:${clientId}`)

/** Of these products, the first one that has try-on in this store, or null. */
async function tryonProduct(prisma, shop, productIds) {
  if (productIds.length === 0) return null
  const rows = await prisma.productMapping.findMany({ where: { shop, productId: { in: productIds } }, select: { productId: true } })
  const mapped = new Set(rows.map((row) => row.productId))
  return productIds.find((id) => mapped.has(id)) ?? null
}

/**
 * Note one thing a visitor did.
 * @returns {Promise<{recorded: boolean, first?: boolean, afterTryon?: boolean, productId?: string}>}
 *   first: not seen before from this visitor today; afterTryon: they had opened try-on.
 */
export async function recordVisit(prisma, { shop, event, visitor, productIds, now = new Date() }) {
  const productId = await tryonProduct(prisma, shop, productIds)
  if (!productId) return { recorded: false }

  const table = prisma.tryonVisitorDay
  const outcome = event === 'cart' || event === 'purchase'
  // Somebody who never saw a try-on product page is in neither group.
  if (outcome && !(await table.findFirst({ where: { shop, visitor, viewedAt: { not: null } } }))) return { recorded: false }

  const day = utcMidnight(now)
  const where = { shop, day, visitor }
  if (!(await table.findFirst({ where }))) {
    if ((await table.count({ where: { shop, day } })) >= MAX_VISITORS_PER_DAY) return { recorded: false }
    await table.createMany({ data: [where], skipDuplicates: true })
  }
  // Conditional writes, so two copies of one event at the same moment agree on
  // which was first.
  const setOnce = async (column) => (await table.updateMany({ where: { ...where, [column]: null }, data: { [column]: now } })).count > 0

  if (!outcome) {
    const viewed = await setOnce('viewedAt')
    if (event === 'shown') return { recorded: true, first: viewed, productId }
    const first = await setOnce('triedAt')
    await prisma.tryonProductDay.upsert({
      where: { shop_day_productId: { shop, day, productId } },
      create: { shop, day, productId, opens: 1 },
      update: { opens: { increment: 1 } },
    })
    return { recorded: true, first, productId }
  }
  const column = event === 'cart' ? 'cartAt' : 'boughtAt'
  const first = await setOnce(column)
  // The latest one counts: a cart before trying on must not hide one after it.
  if (!first) await table.updateMany({ where, data: { [column]: now } })
  const afterTryon = Boolean(await table.findFirst({ where: { shop, visitor, triedAt: { not: null } } }))
  return { recorded: true, first, afterTryon, productId }
}

// The last `days` days, today included, but never before counting (re)started:
// rows from before analytics was turned off and on again are still stored.
const firstDay = ({ days, since, now }) =>
  new Date(Math.max(utcMidnight(now).getTime() - (days - 1) * DAY_MS, since ? utcMidnight(since).getTime() : 0))

/** Clicks on the try-on button per product, most clicked first. */
export async function productClicks(prisma, { shop, days, since = null, now = new Date() }) {
  const rows = await prisma.tryonProductDay.groupBy({
    by: ['productId'], where: { shop, day: { gte: firstDay({ days, since, now }) } }, _sum: { opens: true },
  })
  return rows.map(({ productId, _sum }) => ({ productId, clicks: _sum.opens })).sort((a, b) => b.clicks - a.clicks)
}

/**
 * Totals for the last `days` days (today included), for the two groups:
 * visitors who saw a product page with try-on and opened it, and those who saw
 * one and did not. Cart and purchase count from the first opening on for the
 * first group, and from the first product page on for the second.
 */
export async function summarize(prisma, { shop, days, since = null, now = new Date() }) {
  const from = firstDay({ days, since, now }).toISOString().slice(0, 10)
  const rows = await prisma.$queryRaw`
    WITH person AS (
      SELECT "visitor", MIN("viewedAt") AS viewed, MIN("triedAt") AS tried,
             MAX("cartAt") AS cart, MAX("boughtAt") AS bought
      FROM "TryonVisitorDay"
      WHERE "shop" = ${shop} AND "day" >= CAST(${from} AS date)
      GROUP BY "visitor"
    )
    SELECT (tried IS NOT NULL) AS used,
           COUNT(*)::int AS visitors,
           (COUNT(*) FILTER (WHERE cart >= COALESCE(tried, viewed)))::int AS carts,
           (COUNT(*) FILTER (WHERE bought >= COALESCE(tried, viewed)))::int AS purchases
    FROM person
    WHERE viewed IS NOT NULL
    GROUP BY 1`
  const group = (used) => {
    const row = rows.find((item) => item.used === used)
    return { visitors: row?.visitors ?? 0, carts: row?.carts ?? 0, purchases: row?.purchases ?? 0 }
  }
  return { used: group(true), notUsed: group(false) }
}

/** Daily: delete what is older than the privacy page promises. */
export async function cleanupVisitorDays(prisma, now = new Date()) {
  const before = new Date(utcMidnight(now).getTime() - KEEP_DAYS * DAY_MS)
  await prisma.tryonProductDay.deleteMany({ where: { day: { lt: before } } })
  return (await prisma.tryonVisitorDay.deleteMany({ where: { day: { lt: before } } })).count
}
