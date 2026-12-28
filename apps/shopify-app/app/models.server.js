import { calibrateUpload } from './calibration.server.js'
import { saveModelGlb, readModelGlb, deleteModelGlb } from './storage.server.js'
import { fetchRemoteGlb, assertAllowedGlbUrl, storeNumberOf, MAX_GLB_BYTES } from './remoteGlb.server.js'
import { tagged } from './errors.server.js'
import { forgetBlockSeen } from './storefrontCache.server.js'

// Task 5 core pipeline (HTTP-free, so it's testable without the admin UI):
// calibrate the uploaded GLB via A1, store the normalized bytes, and persist a
// ModelAsset for the shop. Returns a summary for the admin route to display.
// Throws (via calibrateUpload) when the model fails validation.
// `id` fixes the asset's id (AI generations use the generation's id, so a save
// that is re-run after a crash finds the asset instead of making a second one);
// without it the database picks one.
export async function saveCalibratedModel(prisma, shop, glbBytes, filename = null, { id, label = null } = {}) {
  const result = await calibrateUpload(glbBytes)
  const storageRef = `${globalThis.crypto.randomUUID()}.glb`
  await saveModelGlb(storageRef, result.storedGlb)
  const confidence = result.confidence?.overall ?? null
  const asset = await prisma.modelAsset.create({
    data: {
      ...(id ? { id } : {}),
      shop,
      filename: filename || null,
      label: label || null,
      storageRef,
      fitMetadata: result.fitMetadata,
      confidence,
      status: result.needsManual ? 'needs_manual' : 'ready',
    },
  })
  return {
    assetId: asset.id,
    status: result.validation.status,
    source: result.fitMetadata.provenance.source,
    confidence,
    needsManual: result.needsManual,
  }
}

const TEMP_UPLOAD_KEY = /^uploads\/[0-9a-f-]+\.glb$/

/**
 * Finalize a direct (presigned) upload: the client has already PUT the raw GLB to
 * the temp `uploads/<uuid>.glb` key. Read it, size-check it, delete the temp
 * buffer, and run the same calibrate->store->persist pipeline as a normal upload.
 *
 * The temp key is client-supplied, so its shape is validated (never trust a raw
 * key — an attacker could otherwise point us at any object). Size is enforced
 * here authoritatively; the browser check is only UX.
 */
export async function finalizeUpload(prisma, shop, storageRef, filename = null) {
  if (typeof storageRef !== 'string' || !TEMP_UPLOAD_KEY.test(storageRef)) {
    throw tagged('BAD_UPLOAD_KEY', `invalid upload key: ${String(storageRef)}`)
  }
  const bytes = await readModelGlb(storageRef)
  if (!bytes) {
    throw tagged('UPLOAD_MISSING', 'upload expired, please try again')
  }
  if (bytes.length > MAX_GLB_BYTES) {
    await deleteModelGlb(storageRef)
    throw tagged('TOO_LARGE', `upload ${bytes.length} exceeds ${MAX_GLB_BYTES}`)
  }
  // Bytes are in memory now; the temp buffer is no longer needed. Deleting before
  // calibration means a calibration failure leaves no orphan behind either.
  await deleteModelGlb(storageRef)
  return saveCalibratedModel(prisma, shop, bytes, filename)
}

// Task 9: map a product to a calibrated model. Upsert on (shop, productId) so
// re-mapping a product replaces its model instead of creating a duplicate.
/**
 * @param {string[]} [variantIds] the variants try-on is for ([] = all). Left
 *   out, a re-map keeps whatever scope the product already had, so changing
 *   the model never silently widens try-on to every variant.
 */
export async function mapProductToModel(prisma, shop, productId, modelAssetId, productHandle, variantIds) {
  // The asset must belong to this shop. Without this, a client-supplied
  // modelAssetId can create a cross-shop mapping -- and because the FK is
  // ON DELETE RESTRICT, that mapping makes the owning shop's redaction throw
  // on every retry, permanently blocking erasure.
  const owned = await prisma.modelAsset.findFirst({ where: { id: modelAssetId, shop } })
  if (!owned) {
    throw new Error('model asset does not belong to this shop')
  }
  const mapping = await prisma.productMapping.upsert({
    where: { shop_productId: { shop, productId } },
    update: {
      modelAssetId,
      ...(productHandle ? { productHandle } : {}),
      ...(Array.isArray(variantIds) ? { variantIds } : {}),
    },
    create: {
      shop,
      productId,
      productHandle: productHandle || null,
      modelAssetId,
      variantIds: Array.isArray(variantIds) ? variantIds : [],
    },
  })
  // A store that removed every product starts again with nothing recorded.
  await forgetBlockSeen(shop)
  return mapping
}

/**
 * Record that the merchant reviewed a model's fit and accepted it, which
 * clears "Needs fit review" (tryonStatus.server.js). Scoped to the shop: an id
 * from another shop matches nothing.
 * @returns {Promise<boolean>} whether a model was updated
 */
export async function markFitReviewed(prisma, shop, modelAssetId, now = new Date()) {
  if (typeof modelAssetId !== 'string' || !modelAssetId) return false
  const { count } = await prisma.modelAsset.updateMany({
    where: { id: modelAssetId, shop },
    data: { fitReviewedAt: now },
  })
  return count > 0
}

export async function listMappings(prisma, shop) {
  return prisma.productMapping.findMany({
    where: { shop },
    orderBy: { createdAt: 'desc' },
    include: { modelAsset: true },
  })
}

// Block-level GLB: calibrate a merchant-hosted GLB once and cache it, keyed by
// (shop, sourceUrl).
//
// Previously keyed by sourceUrl alone under a synthetic '__block__' shop, which
// shared one calibrated asset across every shop. That made the row invisible to
// purgeShopData: a merchant's block models survived shop/redact permanently,
// even though sourceUrl embeds their CDN store ID. Attribution is per-shop so
// redaction can find them. The cost is that two shops pasting the same URL each
// get their own calibration, which is correct and effectively never happens —
// Shopify CDN URLs embed the store id.
// Bounds S3 and database growth from the public registration endpoint. Dedupe
// by (shop, sourceUrl) already prevents re-calibrating the same file, and only
// the shop's own files are accepted (assertShopsOwnFile).
export const MAX_MODELS_PER_SHOP = 50

// A store's number never changes, so one Admin API call per store is enough.
const storeNumbers = new Map()

/**
 * The registration endpoint cannot tell who is calling, so the file has to show
 * it belongs to the shop: only the merchant can upload to their own Files.
 * Fails closed when Shopify cannot be asked.
 */
async function assertShopsOwnFile(url, shop, getShopGid) {
  const inUrl = storeNumberOf(url)
  if (inUrl && !storeNumbers.has(shop)) {
    try {
      storeNumbers.set(shop, (await getShopGid(shop)).split('/').pop())
    } catch (error) {
      throw tagged('NOT_SHOP_FILE', `store number lookup failed for ${shop}: ${error?.message ?? error?.status}`)
    }
  }
  if (!inUrl || inUrl !== storeNumbers.get(shop)) {
    throw tagged('NOT_SHOP_FILE', `model url is not a file of ${shop}`)
  }
}

/** @param {(shop: string) => Promise<string>} getShopGid asks Shopify for the shop's gid */
export async function registerModelByUrl(prisma, url, shop, getShopGid) {
  // SECURITY-LOAD-BEARING, and it runs first for a reason.
  //
  // Beyond keeping rows attributable (so shop/redact can erase them), this
  // guard is what makes the installed-shop check below sound. Prisma DROPS
  // undefined filter values, so session.findFirst({ where: { shop: undefined } })
  // returns the first session of ANY shop — a request with no shop would find
  // "a" session and pass the gate. Never relax this or move it below the
  // session lookup.
  if (!shop || typeof shop !== 'string' || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    throw tagged('SHOP_INVALID', `invalid shop: ${String(shop)}`)
  }

  // This endpoint is public and unauthenticated, so `shop` is caller-supplied.
  // This check proves the named shop is an installed customer, not that the
  // caller IS that shop. assertShopsOwnFile below covers that: anyone may ask,
  // but only for a file in the shop's own Settings -> Files.
  const installed = await prisma.session.findFirst({ where: { shop }, select: { id: true } })
  if (!installed) {
    throw tagged('SHOP_NOT_INSTALLED', `shop has no installed session: ${shop}`)
  }

  // Validate the URL BEFORE any further database work, not merely inside
  // fetchRemoteGlb further down. Two reasons, both from the design:
  //   1. An unauthenticated caller with a junk url should cost one session
  //      lookup, not three queries.
  //   2. A stored asset whose sourceUrl is not on the allowlist must NOT be
  //      resolvable just because it predates the rule. If dedupe ran first it
  //      would happily return that row and the allowlist would be advisory.
  assertAllowedGlbUrl(url)

  const existing = await prisma.modelAsset.findFirst({ where: { shop, sourceUrl: url } })
  if (existing) {
    return {
      modelUrl: `/models/${existing.id}.glb`,
      fitMetadata: existing.fitMetadata,
      sizeMultiplier: existing.sizeMultiplier,
    }
  }

  // After dedupe: a merchant at the limit must still resolve models they have
  // already registered.
  const owned = await prisma.modelAsset.count({ where: { shop } })
  if (owned >= MAX_MODELS_PER_SHOP) {
    throw tagged('QUOTA_EXCEEDED', `shop at model limit (${MAX_MODELS_PER_SHOP})`)
  }

  await assertShopsOwnFile(url, shop, getShopGid)

  const glbBytes = await fetchRemoteGlb(url)

  const result = await calibrateUpload(glbBytes)
  const storageRef = `${globalThis.crypto.randomUUID()}.glb`
  await saveModelGlb(storageRef, result.storedGlb)

  let filename = null
  try {
    filename = decodeURIComponent(new URL(url).pathname.split('/').pop() || '') || null
  } catch {
    filename = null
  }
  const asset = await prisma.modelAsset.create({
    data: {
      shop,
      sourceUrl: url,
      filename,
      storageRef,
      fitMetadata: result.fitMetadata,
      confidence: result.confidence?.overall ?? null,
      status: result.needsManual ? 'needs_manual' : 'ready',
    },
  })

  return {
    modelUrl: `/models/${asset.id}.glb`,
    fitMetadata: asset.fitMetadata,
    sizeMultiplier: asset.sizeMultiplier,
  }
}
