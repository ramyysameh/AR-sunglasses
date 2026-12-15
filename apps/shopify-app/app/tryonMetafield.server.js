import { tagged } from './errors.server.js'
import { variantNumericId } from './variantScope.js'

/**
 * The theme block cannot query this app's database, so "this product has a
 * model" is mirrored into an app-owned product metafield that Liquid can read:
 *
 *   block.settings.product.metafields["$app:tryon"].enabled.value
 *
 * ProductMapping stays the source of truth; the metafield is a projection of it,
 * and its presence is the storefront's entire gate. A boolean (rather than the
 * asset id) is deliberate: the block only needs to know THAT a model exists --
 * which one it is gets resolved at runtime by /api/tryon-config -- so there is
 * no second copy of a value that changes on every re-map.
 *
 * Owner is the product, so the write is covered by the write_products scope the
 * app already holds. No new scope, no metafield definition: the $app reserved
 * namespace is owned by this app and readable by its own theme app extension.
 */
export const TRYON_NAMESPACE = '$app:tryon'
export const TRYON_KEY = 'enabled'
// Which variants the button is for: a JSON array of numeric variant ids as
// strings (what Liquid's variant.id prints), [] for every variant. A product
// without it -- published before variants existed, or by a caller that only
// knows the product id -- shows the button on every variant, as it always did.
export const VARIANTS_KEY = 'variants'

// metafieldsSet accepts at most 25 metafields per call.
const BATCH = 25

const SET_MUTATION = `#graphql
  mutation PublishTryon($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { field message }
    }
  }`

const DELETE_MUTATION = `#graphql
  mutation UnpublishTryon($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      userErrors { field message }
    }
  }`

// Unmapping a product the merchant has already deleted, or one whose metafield
// is already gone, is a no-op rather than a failure -- the desired end state
// (no metafield) is what we have. Kept narrow on purpose: anything else must
// still surface, because a stale metafield leaves a button that opens to a 404.
const ALREADY_GONE = /not found|does not exist|doesn't exist|no metafield/i

async function mutate(admin, mutation, variables, field) {
  const res = await admin.graphql(mutation, { variables })
  const body = await res.json()
  return [...(body?.data?.[field]?.userErrors ?? []), ...(body?.errors ?? [])]
}

function chunk(items) {
  const out = []
  for (let i = 0; i < items.length; i += BATCH) out.push(items.slice(i, i + BATCH))
  return out
}

function enabledInput(productId) {
  return {
    ownerId: productId,
    namespace: TRYON_NAMESPACE,
    key: TRYON_KEY,
    type: 'boolean',
    value: 'true',
  }
}

function variantsInput(productId, variantIds) {
  const ids = (variantIds ?? []).map(variantNumericId).filter(Boolean)
  return {
    ownerId: productId,
    namespace: TRYON_NAMESPACE,
    key: VARIANTS_KEY,
    type: 'json',
    value: JSON.stringify(ids),
  }
}

// A plain product id publishes only `enabled` and leaves any stored variant
// scope alone (callers that never loaded the mapping must not widen it); a
// { productId, variantIds } item publishes both. Later items win per product.
function toItems(entries) {
  const byProduct = new Map()
  for (const entry of entries ?? []) {
    const item = typeof entry === 'string' ? { productId: entry } : entry
    if (!item?.productId) continue
    const known = byProduct.get(item.productId)
    byProduct.set(item.productId, Array.isArray(item.variantIds) || !known ? item : known)
  }
  return [...byProduct.values()]
}

/**
 * Make the try-on block visible on these products. Idempotent: metafieldsSet
 * overwrites, so re-publishing an already-published mapping is harmless.
 *
 * @param {Array<string | { productId: string, variantIds?: string[] }>} entries
 */
export async function publishMappings(admin, entries) {
  const metafields = toItems(entries).flatMap((item) => (
    Array.isArray(item.variantIds)
      ? [enabledInput(item.productId), variantsInput(item.productId, item.variantIds)]
      : [enabledInput(item.productId)]
  ))
  if (metafields.length === 0) return
  const errors = []
  for (const batch of chunk(metafields)) {
    errors.push(...(await mutate(admin, SET_MUTATION, { metafields: batch }, 'metafieldsSet')))
  }
  if (errors.length) {
    throw tagged('METAFIELD_SET_FAILED', errors.map((e) => e.message).join('; '))
  }
}

export async function publishMapping(admin, productId, variantIds) {
  return publishMappings(admin, [Array.isArray(variantIds) ? { productId, variantIds } : productId])
}

/** Hide the try-on block on these products again. */
export async function unpublishMappings(admin, productIds) {
  const ids = [...new Set(productIds)].filter(Boolean)
  if (ids.length === 0) return
  const errors = []
  const identifiers = ids.flatMap((ownerId) => [
    { ownerId, namespace: TRYON_NAMESPACE, key: TRYON_KEY },
    { ownerId, namespace: TRYON_NAMESPACE, key: VARIANTS_KEY },
  ])
  for (const metafields of chunk(identifiers)) {
    errors.push(...(await mutate(admin, DELETE_MUTATION, { metafields }, 'metafieldsDelete')))
  }
  const real = errors.filter((e) => !ALREADY_GONE.test(e?.message ?? ''))
  if (real.length) {
    throw tagged('METAFIELD_DELETE_FAILED', real.map((e) => e.message).join('; '))
  }
}

export async function unpublishMapping(admin, productId) {
  return unpublishMappings(admin, [productId])
}
