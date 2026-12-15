import { toVariantScope } from './variantScope.js'

const VARIANT_SCOPE_QUERY = `#graphql
  query VariantScope($productId: ID!, $ids: [ID!]!) {
    product(id: $productId) {
      id
      variantsCount { count }
    }
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        product { id }
      }
    }
  }`

/**
 * Check a merchant's variant selection against Shopify before storing it: the
 * ids come from the browser, so keep only variants that really belong to this
 * product, and store [] ("every variant") when the selection covers it all.
 *
 * @returns {Promise<{ variantIds: string[] } | { error: string }>}
 */
export async function resolveVariantScope(admin, productId, requestedIds) {
  const requested = toVariantScope(requestedIds, Infinity)
  // Nothing narrowed: the whole product, no lookup needed.
  if (requested.length === 0) return { variantIds: [] }

  const res = await admin.graphql(VARIANT_SCOPE_QUERY, { variables: { productId, ids: requested } })
  const body = await res.json()
  const product = body?.data?.product
  if (!product) return { error: "That product isn't in your store any more." }

  const owned = (body?.data?.nodes ?? [])
    .filter((node) => node?.id && node.product?.id === productId)
    .map((node) => node.id)
  if (owned.length === 0) {
    return { error: "Those variants aren't on this product any more. Choose the variants again." }
  }
  const total = Number(product.variantsCount?.count)
  return { variantIds: toVariantScope(owned, Number.isFinite(total) ? total : undefined) }
}
