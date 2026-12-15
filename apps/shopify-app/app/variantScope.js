/**
 * Which of a product's variants try-on is for. Shared by the admin (picker,
 * labels) and the server (validation, metafield), so it stays free of server
 * imports.
 *
 * A scope is a list of ProductVariant GIDs. The EMPTY list means "every
 * variant": that is what every mapping meant before variants existed, it needs
 * no upkeep when the merchant adds a variant later, and it is what a merchant
 * gets by ticking the product itself in Shopify's picker.
 */

const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/(\d+)$/

export function isVariantGid(value) {
  return typeof value === 'string' && VARIANT_GID.test(value)
}

/** gid://shopify/ProductVariant/123 -> "123" (what Liquid's variant.id prints). */
export function variantNumericId(gid) {
  const match = typeof gid === 'string' ? gid.match(VARIANT_GID) : null
  return match ? match[1] : null
}

/**
 * Normalise a selection to a stored scope: valid GIDs only, de-duplicated, and
 * collapsed to [] when it covers the whole product (or nothing at all -- a
 * product picked with no variants ticked is the product).
 */
export function toVariantScope(selectedIds, totalVariants) {
  const ids = [...new Set((selectedIds ?? []).filter(isVariantGid))]
  if (ids.length === 0) return []
  if (Number.isFinite(totalVariants) && totalVariants > 0 && ids.length >= totalVariants) return []
  return ids
}

/**
 * Read the `variantIds` form field (a JSON array of GIDs).
 * @returns {string[] | null} null when the field is absent, so callers that
 *   only change the model leave an existing scope alone.
 */
export function parseVariantIdsField(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.filter(isVariantGid) : []
  } catch {
    return []
  }
}

/** "2 of 4 variants", or null when try-on covers the whole product. */
export function variantScopeLabel(variantIds, totalVariants) {
  const count = Array.isArray(variantIds) ? variantIds.length : 0
  if (count === 0) return null
  if (Number.isFinite(totalVariants) && totalVariants > 0) {
    return `${Math.min(count, totalVariants)} of ${totalVariants} variants`
  }
  return count === 1 ? '1 variant' : `${count} variants`
}

/**
 * How Shopify's product picker should open for a product with try-on: the
 * product with its scoped variants ticked, or the whole product when try-on is
 * on every variant.
 */
export function pickerSelection(productId, variantIds) {
  return Array.isArray(variantIds) && variantIds.length > 0
    ? { id: productId, variants: variantIds.map((id) => ({ id })) }
    : { id: productId }
}

/** The variant GIDs ticked for one product in the picker's result. */
export function pickedVariantIds(pickedProduct) {
  return (pickedProduct?.variants ?? []).map((variant) => variant?.id).filter(isVariantGid)
}

/** The picker's product id filter: "id:123" for gid://shopify/Product/123. */
export function productIdQuery(productId) {
  const match = typeof productId === 'string' ? productId.match(/\/Product\/(\d+)$/) : null
  return match ? `id:${match[1]}` : undefined
}
