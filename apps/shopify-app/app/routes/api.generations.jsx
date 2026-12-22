import { authenticate } from '../shopify.server'
import prisma from '../db.server'
import { getAdminPlan, PREVIEW_PLAN } from '../billing.server'
import { presignPhotoUpload } from '../storage.server'
import {
  aiGenerationEnabled,
  assertCanStartGeneration,
  remainingStarts,
  getAllowance,
  listGenerations,
  createGeneration,
  saveGeneration,
  discardGeneration,
  toClientGeneration,
} from '../generations.server'
import { fetchProductImages, importProductPhotos } from '../productPhotos.server'
import { addGeneratedModelToProduct } from '../aiProductMapping.server'
import {
  STATUS_BY_CODE,
  MESSAGES,
  START_LIMIT_CODES,
  shopGidFor,
  deletePhotos,
  createFromImported,
  generateFromProduct,
  codeForPlan,
} from '../generationActions.server'

// Resource route (no default export), for the same reason as api.model-upload:
// fetch() + json() needs a real JSON Response, not the rendered document.
// App Bridge attaches the session token to same-origin relative fetches.

function failureResult(productId, error, planName) {
  const code = codeForPlan(error?.code, planName)
  const known = STATUS_BY_CODE[code]
  if (!known) console.error('AI bulk generation item failed', productId, error)
  return {
    productId,
    code: known ? code : 'UNKNOWN',
    error: known ? MESSAGES[code] : 'Something went wrong. Try again.',
  }
}

function errorResponse(error, planName) {
  const code = codeForPlan(error?.code, planName)
  const status = STATUS_BY_CODE[code]
  if (!status) {
    console.error('AI generation request failed', error)
    return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
  return Response.json({ error: MESSAGES[code], code }, { status })
}

function parseJson(value) {
  try {
    return JSON.parse(value ?? '')
  } catch {
    throw Object.assign(new Error('malformed JSON field'), { code: 'BAD_PHOTOS' })
  }
}

async function requestContext(request) {
  const { session, admin } = await authenticate.admin(request)
  if (!aiGenerationEnabled(session.shop)) {
    return { response: Response.json({ error: 'Not found.' }, { status: 404 }) }
  }
  // No subscription is the Preview tier (one free model), not a refusal.
  const { planName } = await getAdminPlan(admin, session.shop)
  return { shop: session.shop, admin, planName }
}

export const loader = async ({ request }) => {
  const context = await requestContext(request)
  if (context.response) return context.response
  const rows = await listGenerations(prisma, context.shop)
  return Response.json({
    generations: rows.map(toClientGeneration),
    allowance: await getAllowance(prisma, context.shop, context.planName),
  })
}

export const action = async ({ request }) => {
  const context = await requestContext(request)
  if (context.response) return context.response
  const { shop, admin, planName } = context
  const form = await request.formData()
  const intent = form.get('intent')
  const generationId = form.get('generationId')?.toString() ?? null

  try {
    if (intent === 'presign-photos') {
      const files = parseJson(form.get('files'))
      if (!Array.isArray(files) || files.length < 3 || files.length > 4) {
        throw Object.assign(new Error('wrong photo count'), { code: 'BAD_PHOTOS' })
      }
      // Refuse before any upload URL exists, so a start the guard would refuse
      // doesn't leave orphaned photos in storage.
      await assertCanStartGeneration(prisma, shop, undefined, planName)
      const uploads = await Promise.all(
        files.map((file) => presignPhotoUpload({ shop, contentType: file?.type, size: file?.size })),
      )
      return Response.json({ uploads })
    }

    if (intent === 'create' || intent === 'retry') {
      const generation = await createGeneration(prisma, {
        shop,
        shopGid: await shopGidFor(admin),
        photoRefs: intent === 'create' ? parseJson(form.get('photoRefs')) : null,
        retryOf: intent === 'retry' ? generationId : null,
        planName,
      })
      return Response.json({ generation: toClientGeneration(generation) })
    }

    if (intent === 'product-images') {
      const product = await fetchProductImages(admin, form.get('productId')?.toString())
      return Response.json({
        product: { id: product.productId, title: product.title },
        images: product.images.map(({ id, thumbnailUrl, altText }) => ({ id, thumbnailUrl, altText })),
      })
    }

    if (intent === 'create-from-product') {
      // Same reasoning as presign-photos: refuse before anything is stored.
      await assertCanStartGeneration(prisma, shop, undefined, planName)
      const generation = await generateFromProduct({
        admin,
        shop,
        shopGid: await shopGidFor(admin),
        planName,
        productId: form.get('productId')?.toString(),
        imageIds: parseJson(form.get('imageIds')),
      })
      return Response.json({ generation: toClientGeneration(generation) })
    }

    if (intent === 'create-from-products') {
      let items
      try {
        items = JSON.parse(form.get('items')?.toString() ?? '')
      } catch {
        items = null
      }
      const ids = Array.isArray(items)
        ? items.map((item) => (typeof item?.productId === 'string' ? item.productId : null))
        : []
      const stringIds = ids.filter((id) => id !== null)
      if (
        !Array.isArray(items) ||
        items.length < 1 ||
        items.length > 10 ||
        new Set(stringIds).size !== stringIds.length
      ) {
        throw Object.assign(new Error('bad product list'), { code: 'BAD_PRODUCTS' })
      }
      await assertCanStartGeneration(prisma, shop, undefined, planName)
      const shopGid = await shopGidFor(admin)
      // Import every product's photos in parallel (the slow CDN + storage part),
      // then create the generations one after another in request order, so each
      // row's queue/limit decision sees the previous one.
      // Only as many products as the daily and weekly caps still allow are
      // imported at all, so an over-limit request doesn't copy photos it would
      // only delete again.
      let { remaining, code: capCode } = await remainingStarts(prisma, shop)
      // A Preview shop has one free model: import one product's photos, not
      // photos it would only throw away. The rest are told why.
      if (planName === PREVIEW_PLAN && remaining > 1) {
        remaining = 1
        capCode = 'FREE_MODEL_USED'
      }
      const imports = await Promise.allSettled(
        items.map((item, i) => (i < remaining
          ? importProductPhotos({ admin, shop, productId: ids[i], imageIds: item?.imageIds })
          : Promise.resolve(null))),
      )
      const results = []
      let limitHit = null
      for (let i = 0; i < items.length; i++) {
        const productId = ids[i]
        const settled = imports[i]
        if (i >= remaining) {
          results.push({ productId, code: capCode, error: MESSAGES[capCode] })
          continue
        }
        if (settled.status === 'rejected') {
          results.push(failureResult(productId, settled.reason, planName))
          continue
        }
        const imported = settled.value
        if (limitHit) {
          await deletePhotos(imported.photoRefs)
          results.push({ productId, code: limitHit, error: MESSAGES[limitHit] })
          continue
        }
        try {
          const generation = await createFromImported({ shop, shopGid, planName, imported })
          results.push({ productId, generation: toClientGeneration(generation) })
        } catch (error) {
          const code = codeForPlan(error?.code, planName)
          if (START_LIMIT_CODES.has(code)) limitHit = code
          results.push(failureResult(productId, error, planName))
        }
      }
      return Response.json({ results })
    }

    if (intent === 'save') {
      const saved = await saveGeneration(prisma, {
        shop,
        generationId,
        planName,
      })
      if (!saved.productId) return Response.json(saved)
      const mapping = await addGeneratedModelToProduct({
        prisma,
        admin,
        shop,
        planName,
        productId: saved.productId,
        productHandle: saved.productHandle,
        modelAssetId: saved.assetId,
      })
      return Response.json({ ...saved, mapping })
    }

    if (intent === 'discard') {
      await discardGeneration(prisma, shop, generationId)
      return Response.json({ discarded: true })
    }

    return Response.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (error) {
    return errorResponse(error, planName)
  }
}
