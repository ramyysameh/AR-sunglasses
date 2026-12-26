import { authenticate } from '../shopify.server'
import prisma from '../db.server'
import { getAdminPlan } from '../billing.server'
import { aiGenerationEnabled, listGenerations } from '../generations.server'
import {
  MAX_BATCH, bulkOverview, cancelWaiting, clearFinished, pumpBulk, readCandidates, retryItems, startBatch,
} from '../bulkCreate.server'

// Resource route for Create in bulk (no default export), like api.generations.
// `continue` copies photos and starts models, so it gets the longer limit.
export const config = { maxDuration: 60 }

const ERRORS = {
  NO_PLAN: [402, 'Choose a plan to create models in bulk.'],
  BAD_BULK_PRODUCTS: [400, `Choose 1 to ${MAX_BATCH} products.`],
  COLLECTION_NOT_FOUND: [404, 'That collection is no longer available. Pick another one.'],
  NOT_READY: [409, 'That model changed in the meantime. Refresh the page.'],
}

function errorResponse(error) {
  const known = ERRORS[error?.code]
  if (known) return Response.json({ error: known[1], code: error.code }, { status: known[0] })
  console.error('Bulk creation request failed', error)
  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
}

const notFound = () => Response.json({ error: 'Not found.' }, { status: 404 })

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const { shop } = session
  if (!aiGenerationEnabled(shop)) return notFound()
  const params = new URL(request.url).searchParams
  try {
    if (params.has('catalogue')) {
      return Response.json(await readCandidates(prisma, admin, {
        shop, collectionId: params.get('collection') || null, cursor: params.get('cursor') || null,
      }))
    }
    const { planName } = await getAdminPlan(admin, shop)
    return Response.json(await bulkOverview(prisma, {
      shop, planName, group: params.get('group') ?? 'review', page: Number(params.get('page')) || 0,
    }))
  } catch (error) {
    return errorResponse(error)
  }
}

export const action = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const { shop } = session
  if (!aiGenerationEnabled(shop)) return notFound()
  const form = await request.formData()
  try {
    switch (form.get('intent')) {
      case 'start': {
        let items = null
        try { items = JSON.parse(form.get('items')?.toString() ?? '') } catch { /* refused by startBatch */ }
        const { planName } = await getAdminPlan(admin, shop)
        return Response.json(await startBatch(prisma, { shop, planName, items }))
      }
      case 'continue':
        // Collects finished models whose webhook was missed, then starts more.
        await listGenerations(prisma, shop)
        return Response.json(await pumpBulk(prisma, { shop, admin, budgetMs: 25_000 }))
      case 'retry':
        return Response.json({ count: await retryItems(prisma, shop, form.get('itemId')?.toString() || null) })
      case 'cancel':
        return Response.json({ count: await cancelWaiting(prisma, shop) })
      case 'clear':
        return Response.json({ count: await clearFinished(prisma, shop) })
      default:
        return Response.json({ error: 'Unknown action.' }, { status: 400 })
    }
  } catch (error) {
    return errorResponse(error)
  }
}
