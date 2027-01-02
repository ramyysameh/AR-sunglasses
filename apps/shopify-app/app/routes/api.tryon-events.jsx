import db from '../db.server'
import { getShopSubscription, hasFreeAccess, isServable } from '../billing.server'
import { readSettings } from '../analyticsSettings.server'
import { sendTryonEvent } from '../appEvents.server'
import { isCrawler } from '../dailyCounts.server'
import { EVENTS, recordVisit, validPixelKey, visitorId } from '../tryonAnalytics.server'

// Public endpoint: our web pixel (extensions/tryon-pixel) reports here what a
// visitor did. Counted only for a store that switched analytics on, with that
// store's key, for products that have try-on, and never for a crawler. The
// answer is always an empty 204, so it tells a stranger nothing.

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/
const MAX_BODY = 4000
const MAX_PRODUCTS = 50

async function readReport(request) {
  const text = await request.text()
  if (text.length > MAX_BODY) return null
  const report = JSON.parse(text)
  const { shop, key, event, clientId, productIds } = report ?? {}
  if (!SHOP_DOMAIN.test(shop) || !EVENTS.has(event) || !validPixelKey(shop, key)) return null
  if (typeof clientId !== 'string' || !clientId || clientId.length > 200 || !Array.isArray(productIds)) return null
  const ids = productIds.slice(0, MAX_PRODUCTS).map(String).filter((id) => /^\d{1,20}$/.test(id))
  return { shop, event, visitor: visitorId(shop, clientId), productIds: [...new Set(ids)].map((id) => `gid://shopify/Product/${id}`) }
}

// The pixel runs in a sandbox with its own origin; there is nothing to read back.
const done = () => new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*' } })

export const action = async ({ request }) => {
  const report = isCrawler(request) ? null : await readReport(request).catch(() => null)
  if (!report) return done()
  const { shop, event, visitor } = report
  try {
    const { analyticsSince, shopGid } = await readSettings(db, shop)
    if (!analyticsSince) return done()
    if (!hasFreeAccess(shop) && !isServable(await getShopSubscription(db, shop), new Date())) return done()
    const now = new Date()
    const visit = await recordVisit(db, { ...report, now })
    // Shopify Analytics gets each step once per visitor and day, and a cart or
    // purchase only when try-on came first.
    if (visit.recorded && visit.first && (event === 'opened' || visit.afterTryon)) {
      await sendTryonEvent({ shopGid, event, visitor, productId: visit.productId, now })
    }
  } catch (error) {
    console.error('tryon-events: not counted', error)
  }
  return done()
}

export const loader = () => new Response(null, { status: 405 })
