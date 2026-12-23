/**
 * Custom engraving templates: one row per (shop, product) describing the metal
 * piece (shape, sizes, hang hole, border), the back-engraving product option,
 * and the merchant's preview photos with their marks. Task 9 adds saving,
 * validation and the enable switch; the storefront API only reads.
 */

/** The product's template row, or null when there is none. */
export async function getTemplate(db, shop, productId) {
  if (!shop || typeof shop !== 'string' || !productId || typeof productId !== 'string') return null
  return (await db.engraveTemplate.findUnique({ where: { shop_productId: { shop, productId } } })) ?? null
}
