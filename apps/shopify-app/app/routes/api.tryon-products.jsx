import db from '../db.server'
import { getShopSubscription, isServable, hasFreeAccess } from '../billing.server'
import { storefrontFlags } from '../analyticsSettings.server'

// Public endpoint: a collection page with try-on buttons switched on asks which
// of the store's products have try-on, as { handle: product id }. The storefront
// shows the same on each product page, so it is open to every origin.
//
// Same plan rule, caching and failure answer as api.tryon-available.

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/
const CORS = { 'Access-Control-Allow-Origin': '*' }

async function tryonProducts(shop) {
  const [mappings, synced] = await Promise.all([
    db.productMapping.findMany({ where: { shop }, select: { productId: true, productHandle: true, variantIds: true } }),
    db.tryonCatalogItem.findMany({ where: { shop }, select: { productId: true, handle: true } }),
  ])
  // The catalog follows renames but misses some products; the mapping keeps the
  // handle from when try-on was added.
  // shortcut: a product renamed in a store without catalog rows loses its card
  // button; store the new handle in webhooks.products.update if that comes up.
  const current = new Map(synced.map((row) => [row.productId, row.handle]))
  return Object.fromEntries(mappings
    // Try-on for some variants only: a card cannot tell which one it shows.
    .filter(({ variantIds }) => !variantIds?.length)
    .map(({ productId, productHandle }) => [current.get(productId) ?? productHandle, productId.split('/').pop()])
    .filter(([handle]) => handle))
}

export const loader = async ({ request }) => {
  const shop = (new URL(request.url).searchParams.get('shop') || '').toLowerCase()
  if (!SHOP_DOMAIN.test(shop)) {
    return Response.json({ error: 'shop required' }, { status: 400, headers: CORS })
  }
  try {
    const available = hasFreeAccess(shop) || isServable(await getShopSubscription(db, shop), new Date())
    const [products, flags] = available ? await Promise.all([tryonProducts(shop), storefrontFlags(db, shop)]) : [{}, {}]
    return Response.json({ available, ...flags, products }, {
      headers: { ...CORS, 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' },
    })
  } catch (e) {
    console.error('tryon-products: lookup failed', e)
    return Response.json(
      { error: 'temporarily unavailable' },
      { status: 503, headers: { ...CORS, 'Cache-Control': 'no-store', 'Retry-After': '5' } },
    )
  }
}
