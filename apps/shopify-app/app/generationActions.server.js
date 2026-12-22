import prisma from './db.server'
import { deleteModelGlb } from './storage.server'
import { PREVIEW_PLAN } from './billing.server'
import { LIMITS, createGeneration } from './generations.server'
import { importProductPhotos } from './productPhotos.server'

// Create-with-AI pieces shared by the admin route (routes/api.generations.jsx)
// and the MCP tools (mcpTools.server.js), so both refuse, word and clean up
// exactly alike. Moved out of the route unchanged on 2026-12-22.

export const STATUS_BY_CODE = {
  BAD_PHOTOS: 400,
  BAD_PHOTO: 400,
  BAD_PRODUCTS: 400,
  NOT_FOUND: 404,
  PRODUCT_NOT_FOUND: 404,
  NOT_RETRYABLE: 409,
  NOT_READY: 409,
  RETRY_LIMIT: 409,
  GLB_MISSING: 409,
  ALLOWANCE_USED: 403,
  FREE_MODEL_USED: 402,
  TOO_MANY_RUNNING: 429,
  DAILY_LIMIT: 429,
  WEEKLY_LIMIT: 429,
}

// Thrown by createGeneration before it creates the row.
export const PRE_INSERT_CODES = new Set(['BAD_PHOTOS', 'TOO_MANY_RUNNING', 'DAILY_LIMIT', 'WEEKLY_LIMIT', 'ALLOWANCE_USED', 'FREE_MODEL_USED'])

export const MESSAGES = {
  BAD_PHOTOS: 'Choose 3 or 4 photos (front and sides work best).',
  BAD_PRODUCTS: 'Choose 1 to 10 products.',
  BAD_PHOTO: "One of the photos couldn't be used. Use JPG, PNG or WebP photos of 10 MB or less, or choose different product photos.",
  NOT_FOUND: 'That model is no longer available. Refresh the page.',
  PRODUCT_NOT_FOUND: 'That product is no longer available. Pick another one.',
  NOT_RETRYABLE: "This model can't be regenerated right now.",
  NOT_READY: 'This model is still being worked on. Refresh the page.',
  RETRY_LIMIT: "You've used all 3 retries for these photos. Start again with different photos.",
  GLB_MISSING: "This model's file is no longer available. Try generating it again.",
  ALLOWANCE_USED: "You've used all the AI models included in your plan. Upgrade your plan to create more.",
  FREE_MODEL_USED: 'Your free 3D model is used. Choose a plan to create more models.',
  TOO_MANY_RUNNING: 'Too many models are being generated. Wait for one to finish.',
  DAILY_LIMIT: `You've reached today's limit of ${LIMITS.perDay} AI generations. Try again tomorrow.`,
  WEEKLY_LIMIT: `You've reached this week's limit of ${LIMITS.perWeek} AI generations. It resets on Sunday.`,
}

// A bulk request stops at the first of these: every later product would be
// refused the same way, so its imported photos are deleted instead.
export const START_LIMIT_CODES = new Set(['DAILY_LIMIT', 'WEEKLY_LIMIT', 'FREE_MODEL_USED'])

const SHOP_ID_QUERY = `#graphql
  query ShopId {
    shop { id }
  }`

export async function shopGidFor(admin) {
  const res = await admin.graphql(SHOP_ID_QUERY)
  const shopGid = (await res.json())?.data?.shop?.id
  if (!shopGid) throw new Error('shop id lookup failed')
  return shopGid
}

export async function deletePhotos(refs) {
  for (const ref of refs) {
    try {
      await deleteModelGlb(ref)
    } catch (cleanupError) {
      console.error('Failed to clean up imported product photo', ref, cleanupError)
    }
  }
}

// Start (or queue) a generation from photos already imported for a product.
export async function createFromImported({ shop, shopGid, planName, imported }) {
  try {
    return await createGeneration(prisma, {
      shop,
      shopGid,
      photoRefs: imported.photoRefs,
      photoSource: 'product',
      productId: imported.productId,
      productTitle: imported.title,
      productHandle: imported.handle,
      planName,
    })
  } catch (error) {
    // Only when the error says no row was created: createGeneration throws these
    // before its insert. Anything else (a dropped connection after the insert)
    // may have left a row pointing at these photos, so they stay.
    if (PRE_INSERT_CODES.has(error?.code)) await deletePhotos(imported.photoRefs)
    throw error
  }
}

// Import a product's chosen photos and start (or queue) its generation.
export async function generateFromProduct({ admin, shop, shopGid, planName, productId, imageIds }) {
  const imported = await importProductPhotos({ admin, shop, productId, imageIds })
  return createFromImported({ shop, shopGid, planName, imported })
}

// An unpaid (Preview) shop has no plan allowance to "upgrade": when its start is
// refused for the allowance, what it needs to hear is that its one free model
// is used. Every other code, and every paid plan, passes through unchanged.
export function codeForPlan(code, planName) {
  return planName === PREVIEW_PLAN && code === 'ALLOWANCE_USED' ? 'FREE_MODEL_USED' : code
}
