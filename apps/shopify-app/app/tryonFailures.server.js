// Anonymous daily counts of try-ons that went wrong, per store and reason.
// Stores only shop, UTC day, reason and a counter: never an IP, user agent,
// cookie, product or time of day. Read them with scripts/tryon-failures.mjs.
import { bookkeep, DAY_MS, utcMidnight } from './dailyCounts.server.js'

// Must match FAILURE_REASONS in src/support/failureReport.js (the engine),
// which says what each one means.
export const TRYON_FAILURE_REASONS = new Set([
  'no-window', 'insecure-context', 'no-getusermedia', 'no-webgl',
  'permission-denied', 'no-camera', 'camera-busy', 'camera-error', 'camera-silent', 'camera-lost',
  'tracker-download', 'tracker-lost',
  'glasses-refused', 'glasses-failed',
  'start-failed',
  'recovered-camera', 'recovered-tracker',
])

/** Counts one failure. Never throws and never waits longer than `timeoutMs`. */
export async function recordTryonFailure(prisma, { shop, reason, now = new Date(), timeoutMs }) {
  const day = utcMidnight(now)
  await bookkeep(() => prisma.tryonFailure.upsert({
    where: { shop_day_reason: { shop, day, reason } },
    create: { shop, day, reason, count: 1 },
    update: { count: { increment: 1 } },
  }), timeoutMs)
}

/** Totals per store and reason for the last `days` days (today included), largest first. */
export async function tryonFailures(prisma, { days = 30, now = new Date() } = {}) {
  const since = new Date(utcMidnight(now).getTime() - (days - 1) * DAY_MS)
  const rows = await prisma.tryonFailure.groupBy({
    by: ['shop', 'reason'],
    where: { day: { gte: since } },
    _sum: { count: true },
  })
  return rows
    .map(({ shop, reason, _sum }) => ({ shop, reason, count: _sum?.count ?? 0 }))
    .sort((a, b) => b.count - a.count)
}
