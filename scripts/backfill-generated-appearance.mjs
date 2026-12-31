/**
 * Existing saved OpenAI models only. Dry run by default.
 * node scripts/backfill-generated-appearance.mjs store.myshopify.com [--apply]
 * Uses the app database and storage environment. Never changes GLB files.
 */
import { PrismaClient } from '@prisma/client'
import { generatedAppearance } from '../apps/shopify-app/app/generatedAppearance.server.js'
import { readModelGlb } from '../apps/shopify-app/app/storage.server.js'

const [shop, mode] = process.argv.slice(2)
if (!/^[a-z0-9-]+\.myshopify\.com$/.test(shop) || (mode && mode !== '--apply')) {
  throw new Error('Expected a shop domain and optional --apply')
}
const db = new PrismaClient()
try {
  const generations = await db.modelGeneration.findMany({
    where: { shop, status: 'saved', modelAssetId: { not: null } },
    select: { providerJobId: true, modelAssetId: true, photoRefs: true },
  })
  for (const row of generations) {
    if (!row.providerJobId?.startsWith('resp_')) continue
    const where = { shop, id: row.modelAssetId }
    const asset = await db.modelAsset.findFirst({ where, select: { fitMetadata: true } })
    if (!asset || asset.fitMetadata.appearance?.colors) continue
    const refs = row.photoRefs.filter(ref => ref.startsWith('generation-photos/' + shop + '/'))
    const appearance = await generatedAppearance(refs, readModelGlb)
    if (!appearance.colors && asset.fitMetadata.appearance) continue
    const data = { fitMetadata: { ...asset.fitMetadata, appearance } }
    const result = mode === '--apply' && await db.modelAsset.updateMany({
      where: { ...where, fitMetadata: { equals: asset.fitMetadata } }, data,
    })
    console.log(where.id, appearance.colors ? 'photo calibrated' : 'original tint',
      !result ? 'dry run' : result.count ? 'updated' : 'concurrent edit, skipped')
  }
} finally {
  await db.$disconnect()
}
