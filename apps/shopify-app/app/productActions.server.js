import prisma from './db.server'
import { mapProductToModel, markFitReviewed } from './models.server'
import { publishMapping, unpublishMapping } from './tryonMetafield.server'
import { deleteMappingWithRecovery } from './productMappingRecovery.server'
import { getAdminPlan, planLimit, PREVIEW_PLAN } from './billing.server'
import { resolveVariantScope } from './productVariants.server'
import { parseVariantIdsField } from './variantScope'
import { syncCatalogItemSafely, deleteCatalogItemSafely } from './catalogSync.server.js'

// The variants the merchant picked, checked against Shopify. `variantIds: null`
// when the form had no variant field (Change model), so the stored scope stays.
async function variantScopeFromForm(admin, form, productId) {
  const requested = parseVariantIdsField(form.get('variantIds'))
  if (requested === null) return { variantIds: null }
  try {
    return await resolveVariantScope(admin, productId, requested)
  } catch (e) {
    console.error('variant scope lookup failed', e)
    return { error: "Couldn't check the variants with Shopify. Try again." }
  }
}

export async function handleProductAction({ request, admin, shop }) {
  // Unpaid shops run on the Preview tier (one product), not a dead end.
  const { planName } = await getAdminPlan(admin, shop)
  const form = await request.formData()
  const intent = form.get('intent')

  if (intent === 'map') {
    const productId = form.get('productId')?.toString().trim()
    const productHandle = form.get('productHandle')?.toString().trim() || undefined
    const modelAssetId = form.get('modelAssetId')?.toString()
    if (!productId || !modelAssetId) {
      return { error: 'Pick a product and a model.' }
    }
    const scope = await variantScopeFromForm(admin, form, productId)
    if (scope.error) return { error: scope.error }
    // Grandfather existing: only a genuinely NEW product counts against the cap.
    // mapProductToModel upserts on (shop, productId), so a re-map is not new.
    const existing = await prisma.productMapping.findUnique({
      where: { shop_productId: { shop, productId } },
    })
    if (!existing) {
      const limit = planLimit(planName)
      const count = await prisma.productMapping.count({ where: { shop } })
      if (count >= limit) {
        return {
          error: planName === PREVIEW_PLAN
            ? "You've reached your plan's product limit. Choose a plan to add try-on to more products."
            : "You've reached your plan's product limit. Upgrade to add try-on to more products.",
        }
      }
    }
    // Throws when the asset is not this shop's -- a stale model id from a page
    // open since another session deleted it, or a tampered form. Either way the
    // merchant gets the modal's banner, not a raw framework error page, and the
    // internal message stays in the log.
    let mapping
    try {
      mapping = await mapProductToModel(prisma, shop, productId, modelAssetId, productHandle, scope.variantIds ?? undefined)
    } catch (e) {
      console.error('mapProductToModel failed', e)
      return { error: "That model isn't available any more. Pick another one." }
    }
    // Keep the agent-facing try-on catalog in step. Never changes the result.
    await syncCatalogItemSafely(admin, prisma, shop, productId)
    // The mapping is committed; now project it onto the storefront. The block
    // renders only where this metafield exists, so a failure here means a
    // mapping visible in the admin but not on the product page.
    try {
      await publishMapping(admin, productId, mapping?.variantIds ?? [])
    } catch (e) {
      console.error('try-on metafield publish failed', e)
      return {
        error: "Added, but try-on couldn't be turned on for your storefront. Try again.",
        retryable: true,
        productId,
        modelAssetId,
      }
    }
    return { mapped: true }
  }

  if (intent === 'set-variants') {
    const productId = form.get('productId')?.toString().trim()
    if (!productId) return { error: 'Missing product.' }
    const existing = await prisma.productMapping.findUnique({
      where: { shop_productId: { shop, productId } },
    })
    if (!existing) return { error: "This product doesn't have try-on any more." }
    const scope = await variantScopeFromForm(admin, form, productId)
    if (scope.error) return { error: scope.error }
    const variantIds = scope.variantIds ?? []
    // Storefront first: if Shopify refuses, nothing changed anywhere and the
    // merchant can simply try again.
    try {
      await publishMapping(admin, productId, variantIds)
    } catch (e) {
      console.error('try-on variants publish failed', e)
      return { error: "The variants couldn't be updated on your storefront. Nothing was changed; try again." }
    }
    await prisma.productMapping.update({
      where: { shop_productId: { shop, productId } },
      data: { variantIds },
    })
    return { variantsUpdated: true, productId, variantIds }
  }

  if (intent === 'mark-fit-reviewed') {
    const reviewed = await markFitReviewed(prisma, shop, form.get('modelAssetId')?.toString())
    return reviewed ? { fitReviewed: true } : { error: 'That model no longer exists.' }
  }

  if (intent !== 'unmap') {
    return { error: 'Unknown action.' }
  }
  const productId = form.get('productId')?.toString().trim()
  if (!productId) {
    return { error: 'Missing product to remove.' }
  }
  // Unpublish first so a Shopify failure leaves the database mapping in place.
  // The row and its modal then survive revalidation and the merchant can retry.
  try {
    await unpublishMapping(admin, productId)
  } catch (e) {
    console.error('try-on metafield unpublish failed', e)
    return { error: "Try-on couldn't be removed from your storefront. Nothing was changed; try again." }
  }
  const deleteError = await deleteMappingWithRecovery({
    db: prisma,
    admin,
    shop,
    productId,
  })
  if (deleteError) return deleteError
  await deleteCatalogItemSafely(prisma, shop, productId)
  return { unmapped: true }
}
