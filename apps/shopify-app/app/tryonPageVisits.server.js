// Anonymous daily counts of public try-on page views, per store and source.
// Stores only shop, UTC day, source and a counter: never an IP, user agent,
// cookie, product or time of day.

import { bookkeep, DAY_MS, utcMidnight } from './dailyCounts.server.js'

/**
 * Counts one page view. Never throws and never waits longer than `timeoutMs`:
 * a slow or failing database must not slow or break the shopper's page.
 */
export async function recordTryonPageVisit(prisma, { shop, source, now = new Date(), timeoutMs }) {
  const day = utcMidnight(now)
  await bookkeep(() => prisma.tryonPageVisit.upsert({
    where: { shop_day_source: { shop, day, source } },
    create: { shop, day, source, count: 1 },
    update: { count: { increment: 1 } },
  }), timeoutMs)
}

/**
 * Totals for the last 30 days (today included): { total, bySource }.
 * Feeds admin and MCP displays, so any error yields zeros instead of throwing.
 */
export async function tryonPageVisits30d(prisma, shop, now = new Date()) {
  try {
    const since = new Date(utcMidnight(now).getTime() - 29 * DAY_MS)
    const rows = await prisma.tryonPageVisit.groupBy({
      by: ['source'],
      where: { shop, day: { gte: since } },
      _sum: { count: true },
    })
    const bySource = {}
    let total = 0
    for (const row of rows) {
      const n = row._sum?.count ?? 0
      bySource[row.source] = n
      total += n
    }
    return { total, bySource }
  } catch {
    return { total: 0, bySource: {} }
  }
}
