import db from '../db.server'
import { getShopSubscription, isServable, hasFreeAccess } from '../billing.server'
import { storefrontFlags } from '../analyticsSettings.server'

// Public endpoint: the storefront button script asks it whether this shop may
// show try-on at all, and removes its buttons when the answer is no. Without
// it, a shop with no plan (or past its grace period) kept both buttons on every
// product page: the live try-on then opened the camera with this app's default
// frame instead of the product, and the photo try-on failed on every upload.
//
// Same rule as the paid routes (api.tryon-config, api.photo-tryon): comped, or a
// subscription that is ACTIVE or still inside its grace window. Only the
// shop's own servable state is returned -- nothing a shopper could not already
// learn by clicking the button -- so it is open to every origin: the script runs
// on the merchant's storefront domain and must read the answer.
//
// Cached at the edge for a few minutes: it is fetched on every product view, and
// a shop that subscribes sees its buttons back within s-maxage. A database
// failure answers 503 with no cache, and the script keeps the buttons -- a
// paying merchant must never lose try-on over a database blip.

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/

const CORS = { 'Access-Control-Allow-Origin': '*' }

export const loader = async ({ request }) => {
  const shop = (new URL(request.url).searchParams.get('shop') || '').toLowerCase()
  if (!SHOP_DOMAIN.test(shop)) {
    return Response.json({ error: 'shop required' }, { status: 400, headers: CORS })
  }

  let available = hasFreeAccess(shop)
  if (!available) {
    try {
      available = isServable(await getShopSubscription(db, shop), new Date())
    } catch (e) {
      console.error('tryon-available: subscription lookup failed', e)
      return Response.json(
        { error: 'temporarily unavailable' },
        { status: 503, headers: { ...CORS, 'Cache-Control': 'no-store', 'Retry-After': '5' } },
      )
    }
  }

  return Response.json(
    // `analytics` / `google`: what the merchant switched on; absent when off.
    { available, ...(available ? await storefrontFlags(db, shop) : {}) },
    {
      headers: {
        ...CORS,
        'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
      },
    },
  )
}
