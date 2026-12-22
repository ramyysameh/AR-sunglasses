import { syncCatalogItems, deleteCatalogItems } from './tryonCatalog.server.js'
import { isOptedOut } from './agentListing.server.js'

/**
 * Re-read one product into the agent-facing try-on catalog. Never throws: the
 * merchant's mapping has already been committed, and a catalog hiccup must not
 * look like a failed action. The daily sweep repairs anything missed here.
 */
export async function syncCatalogItemSafely(admin, prisma, shop, productId) {
  try {
    // Opted-out stores keep no catalog rows; an unreadable setting also skips.
    if (await isOptedOut(prisma, shop)) return
    await syncCatalogItems(admin, prisma, shop, [productId])
  } catch (error) {
    console.error('catalog sync after mapping failed', shop, productId, error)
  }
}

/** Drop one product's catalog row after its try-on was removed. Never throws. */
export async function deleteCatalogItemSafely(prisma, shop, productId) {
  try {
    await deleteCatalogItems(prisma, shop, [productId])
  } catch (error) {
    console.error('catalog delete after unmap failed', shop, productId, error)
  }
}
