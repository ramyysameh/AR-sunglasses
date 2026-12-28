import { deleteModelGlb, deletePrefix } from './storage.server.js'
import { purgeShopEngraving } from './engraveStore.server.js'
import { deleteShopMcpData } from './mcpAuth.server.js'

/**
 * Erases every trace of a shop: S3 objects first, then database rows.
 *
 * ORDER IS LOAD-BEARING. `ModelAsset.storageRef` is the only record of which
 * S3 objects belong to a shop. Deleting rows first and then failing on storage
 * would permanently lose that index, orphaning the objects in the bucket with
 * no way to find them again. Deleting storage first inverts the failure into a
 * safe one: the error propagates, the route returns 500, Shopify retries, and
 * because no row was touched the retry recomputes an identical list. S3 delete
 * on an absent key and Prisma deleteMany on an empty match are both no-ops, so
 * repeated delivery is clean.
 *
 * Database order is forced by the ProductMapping -> ModelAsset foreign key.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {string} shop myshopify domain, from an HMAC-verified payload
 */
export async function purgeShopData(prisma, shop) {
  // D7. This function is reused outside the HMAC-verified webhook path
  // (support tooling, manual redaction), where `shop` carries no guarantee.
  // Prisma drops undefined filter values rather than matching nothing, so
  // deleteMany({ where: { shop: undefined } }) silently becomes
  // deleteMany({}) and deletes EVERY TENANT'S ROWS. Verified against Neon on
  // Prisma 6.19.3. Guard before any client call.
  if (!shop || typeof shop !== 'string') {
    throw new TypeError(
      `purgeShopData: refusing to purge with invalid shop: ${String(shop)}`,
    )
  }

  const assets = await prisma.modelAsset.findMany({
    where: { shop },
    select: { storageRef: true },
  })

  for (const { storageRef } of assets) {
    await deleteModelGlb(storageRef)
  }

  // AI generations (spec 2026-09-30): photos and unsaved models are S3 objects
  // indexed only by these rows, so they go before the rows, same as assets.
  const generations = await prisma.modelGeneration.findMany({
    where: { shop },
    select: { photoRefs: true, glbRef: true },
  })
  for (const { photoRefs, glbRef } of generations) {
    for (const key of Array.isArray(photoRefs) ? photoRefs : []) await deleteModelGlb(key)
    if (glbRef) await deleteModelGlb(glbRef)
  }

  // Custom engraving: every file under engrave/<shop>/ (designs, shopper photos,
  // template photos, and files of half-saved designs no row points at) goes in
  // one prefix delete before the design and template rows (purgeShopEngraving
  // keeps that order and guards an empty shop).
  await purgeShopEngraving(prisma, shop, deletePrefix)

  // FreeModelClaim is intentionally NOT deleted. It records that this shop
  // domain already had its one free AI model (shop domain + timestamps only, no
  // merchant or customer data), so uninstalling and reinstalling - which sends
  // shop/redact - can't reset the free model. Abuse prevention.
  const mappings = await prisma.productMapping.deleteMany({ where: { shop } })
  const deletedAssets = await prisma.modelAsset.deleteMany({ where: { shop } })
  const sessions = await prisma.session.deleteMany({ where: { shop } })
  // ShopSubscription is shop-keyed merchant data and has no foreign keys, so its
  // delete order is unconstrained; after sessions keeps the FK-forced order intact.
  const subscriptions = await prisma.shopSubscription.deleteMany({ where: { shop } })
  // No foreign keys; deleted last so a failure above leaves the index intact.
  const generationRows = await prisma.modelGeneration.deleteMany({ where: { shop } })
  // Bulk creation queue and try-on analytics; no foreign keys.
  await prisma.bulkItem.deleteMany({ where: { shop } })
  await prisma.tryonVisitorDay.deleteMany({ where: { shop } })
  await prisma.tryonProductDay.deleteMany({ where: { shop } })
  // Photo try-on request counters (salted IP hashes); no foreign keys.
  const photoTryons = await prisma.photoTryon.deleteMany({ where: { shop } })
  // Per-product photo try-on switches; no foreign keys.
  await prisma.photoTryonOff.deleteMany({ where: { shop } })
  // OpenAI token counts per call; no foreign keys.
  await prisma.openAiUsage.deleteMany({ where: { shop } })
  // Anonymous daily try-on page visit counts (shop, day, source, count); no foreign keys.
  // Guarded by the shop check at the top, like every neighbour.
  await prisma.tryonPageVisit.deleteMany({ where: { shop } })
  // Anonymous daily try-on failure counts (shop, day, reason, count); no foreign keys.
  // Guarded by the shop check at the top, like every neighbour.
  await prisma.tryonFailure.deleteMany({ where: { shop } })
  // Public listing copy and per-store agent-search switch; no foreign keys.
  // Guarded by the shop check at the top, like every neighbour.
  await prisma.tryonCatalogItem.deleteMany({ where: { shop } })
  await prisma.shopSetting.deleteMany({ where: { shop } })
  // Connected AI assistants (MCP grants and unused sign-in codes); no foreign keys.
  await deleteShopMcpData(prisma, shop)

  return {
    storageRefs: assets.length,
    mappings: mappings.count,
    assets: deletedAssets.count,
    sessions: sessions.count,
    subscriptions: subscriptions.count,
    generations: generationRows.count,
    photoTryons: photoTryons.count,
  }
}
