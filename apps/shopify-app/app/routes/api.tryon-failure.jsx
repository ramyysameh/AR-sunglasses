import db from '../db.server'
import { getShopSubscription, hasFreeAccess, isServable } from '../billing.server'
import { isCrawler } from '../dailyCounts.server'
import { recordTryonFailure, TRYON_FAILURE_REASONS } from '../tryonFailures.server'

// Public endpoint: the try-on page reports here when it could not start, or
// stopped, so failures show up without waiting for a merchant to complain.
//
// Unauthenticated like the other storefront routes, and it returns nothing.
// Only stores that may show try-on are counted, and only known reasons, so a
// stranger can raise a number but cannot fill the table. Crawlers are left out:
// most have no 3D graphics and would bury the real failures.

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/
const MAX_BODY = 500

async function readReport(request) {
  const text = await request.text()
  if (text.length > MAX_BODY) return null
  const report = JSON.parse(text)
  return SHOP_DOMAIN.test(report?.shop) && TRYON_FAILURE_REASONS.has(report.reason) ? report : null
}

export const action = async ({ request }) => {
  const report = isCrawler(request) ? null : await readReport(request).catch(() => null)
  if (report) {
    const { shop, reason } = report
    try {
      if (hasFreeAccess(shop) || isServable(await getShopSubscription(db, shop), new Date())) {
        await recordTryonFailure(db, { shop, reason })
      }
    } catch (e) {
      console.error('tryon-failure: not counted', e)
    }
  }
  // 204 regardless: nobody reads the answer.
  return new Response(null, { status: 204 })
}
