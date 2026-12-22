// Anonymous daily counts of public try-on page views, per store and source.
// Stores only shop, UTC day, source and a counter: never an IP, user agent,
// cookie, product or time of day.

const DAY_MS = 24 * 60 * 60 * 1000

function utcMidnight(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

/**
 * Counts one page view. Never throws and never waits longer than `timeoutMs`:
 * a slow or failing database must not slow or break the shopper's page.
 */
export async function recordTryonPageVisit(prisma, { shop, source, now = new Date(), timeoutMs = 300 }) {
  let timer
  try {
    const day = utcMidnight(now)
    const write = Promise.resolve(
      prisma.tryonPageVisit.upsert({
        where: { shop_day_source: { shop, day, source } },
        create: { shop, day, source, count: 1 },
        update: { count: { increment: 1 } },
      }),
    )
    write.catch(() => {}) // a late rejection after the timeout must not go unhandled
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
    await Promise.race([write, timeout])
  } catch {
    // swallowed on purpose
  } finally {
    clearTimeout(timer)
  }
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
