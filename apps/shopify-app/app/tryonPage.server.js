// Logic behind the public shopper try-on page (/try/<store>/<handle>), kept out
// of the route so it can be tested without the router or the Shopify library.
//
// The page is public: the only inputs are the URL (store, handle, ?size,
// ?utm_source) and the Referer header. Everything else comes from our own
// database and the shop's Admin API, and a shop is only ever queried when it
// has an offline session (it installed the app), so a stranger cannot make us
// call the Admin API for arbitrary names.

import { getShopSubscription, hasFreeAccess, isServable } from './billing.server'
import { STORE_SUBDOMAIN_RE, isValidHandle, parseTryonSize, shopperLinkUrl, visitSource } from './shopperLink.js'
import { variantNumericId } from './variantScope.js'
import { recordTryonPageVisit } from './tryonPageVisits.server.js'

const LOOKUPS_PER_WINDOW = 20
const HTTPS_RE = /^https:\/\//
const CACHE_TTL_MS = 60_000
const CACHE_MAX_ENTRIES = 500

const PRODUCT_QUERY = `#graphql
  query TryonPageProduct($handle: String!) {
    shop { name primaryDomain { url } }
    productByIdentifier(identifier: { handle: $handle }) {
      id
      title
      status
      onlineStoreUrl
      featuredImage { url altText }
      variants(first: 50) { nodes { id title availableForSale } }
    }
  }`

const productCache = new Map()

// Cache-miss Admin lookups per shop in the last 60 s (per instance). The page
// is public, so a flood of distinct handles must not drain a shop's API budget.
const lookupTimes = new Map()

export function clearTryonPageCache() {
  productCache.clear()
  lookupTimes.clear()
}

class LookupCapError extends Error {}

function reserveLookup(shop, now) {
  const t = now.getTime()
  const recent = (lookupTimes.get(shop) ?? []).filter((at) => t - at < CACHE_TTL_MS)
  if (recent.length >= LOOKUPS_PER_WINDOW) {
    lookupTimes.set(shop, recent)
    throw new LookupCapError('per-shop lookup cap reached')
  }
  recent.push(t)
  lookupTimes.set(shop, recent)
}

async function defaultAdminFor(shop) {
  const { unauthenticated } = await import('./shopify.server')
  return unauthenticated.admin(shop)
}

/** Shop + product from the Admin API, cached per instance for 60 s. Throws on failure (never cached). */
async function lookupProduct({ shop, handle, adminFor, now }) {
  const key = `${shop}|${handle}`
  const hit = productCache.get(key)
  if (hit && now.getTime() - hit.at < CACHE_TTL_MS) return hit.value

  reserveLookup(shop, now)
  const { admin } = await adminFor(shop)
  const response = await admin.graphql(PRODUCT_QUERY, { variables: { handle } })
  const json = await response.json()
  if (json?.errors?.length || !json?.data) throw new Error('Admin API returned no data')
  const value = { shop: json.data.shop ?? null, product: json.data.productByIdentifier ?? null }

  if (productCache.size >= CACHE_MAX_ENTRIES) productCache.delete(productCache.keys().next().value)
  productCache.set(key, { at: now.getTime(), value })
  return value
}

/**
 * @returns {Promise<
 *   | { status: 404 }
 *   | { status: 200, kind: 'unavailable', storeName?: string, linkUrl: string }
 *   | { status: 200, kind: 'tryon', shop: string, storeName: string, title: string,
 *       imageUrl: string|null, imageAlt: string, productGid: string, onlineStoreUrl: string,
 *       cartBase: string, variants: {id: string, numericId: string, title: string}[],
 *       size: number, pageUrl: string }
 * >}
 */
export async function loadTryonPage({ db, store, handle, searchParams, referer, crawler = false, now = new Date(), adminFor = defaultAdminFor }) {
  if (typeof store !== 'string' || !STORE_SUBDOMAIN_RE.test(store) || !isValidHandle(handle)) return { status: 404 }
  const shop = `${store}.myshopify.com`

  const shopHome = `https://${shop}/`
  const productPage = `https://${shop}/products/${handle}`

  let installed
  try {
    installed = await db.session.findFirst({ where: { shop, isOnline: false }, select: { id: true } })
  } catch (error) {
    // DB outage: send the shopper to the product page rather than a 500.
    console.error('try page: install lookup failed', error)
    return { status: 200, kind: 'unavailable', linkUrl: productPage }
  }
  if (!installed) return { status: 404 }

  // A lookup failure means no camera, never a free pass.
  let servable = false
  try {
    servable = hasFreeAccess(shop, now) || isServable(await getShopSubscription(db, shop), now)
  } catch (error) {
    console.error('try page: plan lookup failed', error)
  }
  if (!servable) return { status: 200, kind: 'unavailable', linkUrl: productPage }

  let looked
  try {
    looked = await lookupProduct({ shop, handle, adminFor, now })
  } catch (error) {
    if (error instanceof LookupCapError) return { status: 200, kind: 'unavailable', linkUrl: productPage }
    console.error('try page: product lookup failed', error)
    return { status: 200, kind: 'unavailable', linkUrl: shopHome }
  }
  const { product } = looked
  const storeName = looked.shop?.name || store
  if (!product || product.status !== 'ACTIVE' || !HTTPS_RE.test(product.onlineStoreUrl ?? '')) {
    return { status: 200, kind: 'unavailable', storeName, linkUrl: shopHome }
  }

  let mapping
  try {
    mapping = await db.productMapping.findUnique({
      where: { shop_productId: { shop, productId: product.id } },
      select: { variantIds: true },
    })
  } catch (error) {
    console.error('try page: mapping lookup failed', error)
    return { status: 200, kind: 'unavailable', storeName, linkUrl: product.onlineStoreUrl }
  }
  if (!mapping) return { status: 200, kind: 'unavailable', storeName, linkUrl: product.onlineStoreUrl }

  const scope = mapping.variantIds ?? []
  const variants = (product.variants?.nodes ?? [])
    .filter((v) => v.availableForSale && (scope.length === 0 || scope.includes(v.id)))
    .map((v) => ({ id: v.id, numericId: variantNumericId(v.id), title: v.title }))
    .filter((v) => v.numericId)

  const source = visitSource({ utmSource: searchParams?.get?.('utm_source'), referer })
  try {
    if (!crawler) await recordTryonPageVisit(db, { shop, source, now })
  } catch {
    // counting must never break the page
  }

  return {
    status: 200,
    kind: 'tryon',
    shop,
    storeName,
    title: product.title,
    imageUrl: product.featuredImage?.url ?? null,
    imageAlt: product.featuredImage?.altText || product.title,
    productGid: product.id,
    onlineStoreUrl: product.onlineStoreUrl,
    cartBase: (HTTPS_RE.test(looked.shop?.primaryDomain?.url ?? '') ? looked.shop.primaryDomain.url : `https://${shop}`).replace(/\/+$/, ''),
    variants,
    size: parseTryonSize(searchParams?.get?.('size')),
    pageUrl: shopperLinkUrl(shop, handle),
  }
}
