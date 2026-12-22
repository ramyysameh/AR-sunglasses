import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import prisma from './db.server'
import { getAdminPlan, pricingUrlFor, PREVIEW_PLAN } from './billing.server'
import { planUsage } from './planUsage.server'
import { listMappings } from './models.server'
import { fetchProductsByIds } from './products.server'
import { fetchProductImages } from './productPhotos.server'
import { isOnTheme, needsFitReview, productStatus } from './tryonStatus.server'
import { shopperLinkUrl } from './shopperLink'
import { tryonPageVisits30d } from './tryonPageVisits.server'
import { previewUrl } from './adminLinks.server'
import { signPreviewToken } from './previewToken.server'
import { handleProductAction } from './productActions.server'
import { parseModelSize, MODEL_SIZE_MIN, MODEL_SIZE_MAX } from './modelSize'
import { addGeneratedModelToProduct } from './aiProductMapping.server'
import {
  aiGenerationEnabled,
  assertCanStartGeneration,
  discardGeneration,
  getAllowance,
  listGenerations,
  remainingStarts,
  saveGeneration,
  toClientGeneration,
  LIMITS,
} from './generations.server'
import { MESSAGES, STATUS_BY_CODE, codeForPlan, generateFromProduct, shopGidFor } from './generationActions.server'
import { NO_PLAN_MESSAGE } from './mcpPlan.server'
import { getAgentListing } from './agentListing.server'

// The merchant MCP server's tools (spec 2026-12-22-merchant-mcp-server-design.md).
// Every tool acts for ONE shop, the one the access token was issued for, and
// goes through the same server code as the admin, so plan limits, AI limits and
// wording are the admin's own.

export const SERVER_INFO = { name: 'ar-try-on', title: 'AR Try-on', version: '1.0.0' }

export const INSTRUCTIONS = `AR Try-on adds live 3D virtual try-on for glasses and sunglasses to a Shopify store's product pages.
Each try-on product is mapped to a 3D model. Models come from uploaded .glb files or from "Create with AI", which builds one from 3 or 4 product photos.
Start with get_store_status. AI assistant access comes with an active plan; without one, tools answer with a link to choose a plan. Use find_products to get product ids. AI models count toward the store's plan allowance and daily/weekly limits, so confirm with the merchant before starting one.
Creating an AI model takes several minutes: start it with start_ai_model, check it with list_ai_generations, then save_ai_model when its status is "ready".`

const PRODUCT_GID = /^gid:\/\/shopify\/Product\/\d+$/

/** A Product GID from a GID or a bare numeric id, or null. */
export function toProductGid(value) {
  const text = String(value ?? '').trim()
  if (/^\d+$/.test(text)) return `gid://shopify/Product/${text}`
  return PRODUCT_GID.test(text) ? text : null
}

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] })
const fail = (message, extra = {}) => ({
  content: [{ type: 'text', text: JSON.stringify({ error: message, ...extra }, null, 2) }],
  isError: true,
})

// A tool's own failure (refused, not found) goes back to the model as a tool
// error it can explain; only real bugs are logged.
function guarded(name, handler) {
  return async (args) => {
    try {
      return await handler(args ?? {})
    } catch (error) {
      console.error(`mcp tool ${name} failed`, error)
      return fail('Something went wrong. Try again.')
    }
  }
}

function formRequest(fields) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) form.set(k, String(v))
  }
  return new Request('https://mcp.internal/product-action', { method: 'POST', body: form })
}

function generationError(error, planName, shop) {
  const code = codeForPlan(error?.code, planName)
  if (!STATUS_BY_CODE[code]) throw error
  const needsPlan = ['ALLOWANCE_USED', 'FREE_MODEL_USED'].includes(code)
  return fail(MESSAGES[code], { code, ...(needsPlan ? { pricingUrl: pricingUrlFor(shop) } : {}) })
}

const FIND_PRODUCTS_QUERY = `#graphql
  query McpFindProducts($first: Int!, $query: String) {
    products(first: $first, query: $query, sortKey: TITLE) {
      nodes {
        id
        title
        handle
        status
        mediaCount { count }
      }
    }
  }`

/**
 * @param {{ shop: string, admin: { graphql: Function }, engineUrl: string, planActive: boolean }} context
 * planActive: whether the store has an active plan (mcpPlan.server.js). Without
 * one, every tool but get_store_status answers with the plan message, so a
 * lapsed store stays connected and works again once it chooses a plan.
 */
export function buildMcpServer({ shop, admin, engineUrl, planActive }) {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS })
  const plan = () => getAdminPlan(admin, shop)
  const gated = (name, handler) => guarded(name, (args) => (planActive === true
    ? handler(args)
    : fail(NO_PLAN_MESSAGE, { code: 'NO_PLAN', pricingUrl: pricingUrlFor(shop) })))

  // ---------------------------------------------------------------- read

  server.registerTool('get_store_status', {
    title: 'Store status',
    description: "The store's AR Try-on plan, how many try-on products and AI models it has used and has left, whether try-on is live for shoppers, how many times shoppers opened the store's try-on pages in the last 30 days (by source), whether its try-on frames are listed in AI shopping search, and links to choose a plan.",
    inputSchema: {},
    annotations: { title: 'Store status', readOnlyHint: true, openWorldHint: false },
  }, guarded('get_store_status', async () => {
    const { planName, paid } = await plan()
    const [mappings, modelCount, allowance, starts, shopperVisits30d, listedInAgentSearch] = await Promise.all([
      prisma.productMapping.findMany({ where: { shop }, select: { blockSeenAt: true, lastSeenLiveAt: true } }),
      prisma.modelAsset.count({ where: { shop } }),
      getAllowance(prisma, shop, planName),
      remainingStarts(prisma, shop),
      tryonPageVisits30d(prisma, shop),
      getAgentListing(prisma, shop),
    ])
    const usage = planUsage({ planName, used: mappings.length, shop })
    return ok({
      store: shop,
      plan: planName,
      paid,
      assistantAccess: planActive === true ? 'active' : NO_PLAN_MESSAGE,
      previewTier: planName === PREVIEW_PLAN
        ? 'No plan chosen yet: one product and one free AI model to try. Shoppers see try-on once a plan is chosen.'
        : undefined,
      tryOnProducts: { used: usage.used, limit: usage.unlimited ? 'unlimited' : usage.limit },
      models: modelCount,
      aiModels: {
        enabled: aiGenerationEnabled(shop),
        used: allowance.used,
        allowance: allowance.unlimited ? 'unlimited' : allowance.allowance,
        left: allowance.unlimited ? 'unlimited' : allowance.freeRemaining,
        startsLeftNow: starts.remaining,
        limits: { perDay: LIMITS.perDay, perWeek: LIMITS.perWeek, runningAtOnce: LIMITS.running },
      },
      liveOnStorefront: mappings.some((m) => isOnTheme(m)),
      shopperVisits30d,
      listedInAgentSearch,
      pricingUrl: pricingUrlFor(shop),
    })
  }))

  server.registerTool('list_tryon_products', {
    title: 'Try-on products',
    description: 'Products that have try-on, with their 3D model, which variants it covers, and status (live, not on theme yet, or the fit needs review). Each product includes the public shopper try-on link.',
    inputSchema: {},
    annotations: { title: 'Try-on products', readOnlyHint: true, openWorldHint: false },
  }, gated('list_tryon_products', async () => {
    const mappings = await listMappings(prisma, shop)
    let products = new Map()
    try {
      products = await fetchProductsByIds(admin, mappings.map((m) => m.productId))
    } catch (error) {
      console.error('mcp: product enrichment failed', error)
    }
    const storeLive = mappings.some((m) => isOnTheme(m))
    return ok({
      products: mappings.map((m) => {
        const product = products.get(m.productId)
        const handle = product?.handle ?? m.productHandle ?? null
        let shopperLink = null
        try {
          shopperLink = handle ? shopperLinkUrl(shop, handle) : null
        } catch {
          shopperLink = null
        }
        return {
          productId: m.productId,
          title: product?.title ?? null,
          handle,
          shopperLink,
          modelId: m.modelAssetId,
          modelName: m.modelAsset?.label ?? m.modelAsset?.filename ?? null,
          variants: m.variantIds?.length ? m.variantIds : 'all',
          status: productStatus(m, { storeLive }).label,
        }
      }),
    })
  }))

  server.registerTool('list_models', {
    title: '3D models',
    description: "The store's 3D glasses models: name, whether it was made with AI, whether its fit needs review, its size on faces, and which products use it.",
    inputSchema: {},
    annotations: { title: '3D models', readOnlyHint: true, openWorldHint: false },
  }, gated('list_models', async () => {
    const [assets, mappings, generated] = await Promise.all([
      prisma.modelAsset.findMany({ where: { shop }, orderBy: { createdAt: 'desc' } }),
      prisma.productMapping.findMany({ where: { shop }, select: { productId: true, modelAssetId: true } }),
      prisma.modelGeneration.findMany({ where: { shop, status: 'saved' }, select: { modelAssetId: true } }),
    ])
    const aiIds = new Set(generated.map((g) => g.modelAssetId).filter(Boolean))
    return ok({
      models: assets.map((a) => ({
        modelId: a.id,
        name: a.label ?? a.filename ?? 'Untitled model',
        source: aiIds.has(a.id) ? 'ai' : 'upload',
        needsFitReview: needsFitReview(a),
        size: a.sizeMultiplier ?? 1,
        products: mappings.filter((m) => m.modelAssetId === a.id).map((m) => m.productId),
        createdAt: a.createdAt,
      })),
    })
  }))

  server.registerTool('find_products', {
    title: 'Find products',
    description: "Search the store's products (Shopify search syntax, e.g. \"aviator\" or \"tag:sunglasses\"). Returns product ids, how many photos each has, and whether it already has try-on.",
    inputSchema: {
      query: z.string().max(200).optional().describe('Search text. Leave empty to list products by title.'),
      limit: z.number().int().min(1).max(50).optional().describe('How many to return (default 20).'),
    },
    annotations: { title: 'Find products', readOnlyHint: true, openWorldHint: false },
  }, gated('find_products', async ({ query, limit }) => {
    const res = await admin.graphql(FIND_PRODUCTS_QUERY, { variables: { first: limit ?? 20, query: query?.trim() || null } })
    const body = await res.json()
    const nodes = body?.data?.products?.nodes ?? []
    const mapped = new Set((await prisma.productMapping.findMany({
      where: { shop, productId: { in: nodes.map((n) => n.id) } },
      select: { productId: true },
    })).map((m) => m.productId))
    return ok({
      products: nodes.map((n) => ({
        productId: n.id,
        title: n.title,
        handle: n.handle,
        status: n.status,
        photos: n.mediaCount?.count ?? null,
        hasTryOn: mapped.has(n.id),
      })),
    })
  }))

  server.registerTool('list_product_photos', {
    title: 'Product photos',
    description: 'The photos on one product, with their ids. A 3D model is built from 3 or 4 of them; front and both sides work best.',
    inputSchema: { productId: z.string().describe('Product id (gid://shopify/Product/... or the number).') },
    annotations: { title: 'Product photos', readOnlyHint: true, openWorldHint: false },
  }, gated('list_product_photos', async ({ productId }) => {
    const gid = toProductGid(productId)
    if (!gid) return fail('That is not a product id.')
    try {
      const product = await fetchProductImages(admin, gid)
      return ok({
        productId: product.productId,
        title: product.title,
        photos: product.images.map(({ id, thumbnailUrl, altText }) => ({ imageId: id, url: thumbnailUrl, alt: altText ?? null })),
      })
    } catch (error) {
      if (error?.code === 'PRODUCT_NOT_FOUND') return fail(MESSAGES.PRODUCT_NOT_FOUND ?? 'That product was not found.')
      throw error
    }
  }))

  server.registerTool('get_preview_link', {
    title: 'Preview link',
    description: "A link that opens one product's try-on on the merchant's own phone or computer, for 24 hours, even before a plan is chosen. The product must have try-on.",
    inputSchema: { productId: z.string().describe('Product id (gid://shopify/Product/... or the number).') },
    annotations: { title: 'Preview link', readOnlyHint: true, openWorldHint: false },
  }, gated('get_preview_link', async ({ productId }) => {
    const gid = toProductGid(productId)
    if (!gid) return fail('That is not a product id.')
    const mapping = await prisma.productMapping.findUnique({ where: { shop_productId: { shop, productId: gid } } })
    if (!mapping) return fail("This product doesn't have try-on. Map a model to it first.")
    const url = previewUrl({ engineUrl, shop, productId: gid, token: signPreviewToken({ shop, productId: gid }) })
    return ok({ productId: gid, previewUrl: url, expiresInHours: 24 })
  }))

  server.registerTool('list_ai_generations', {
    title: 'AI model jobs',
    description: 'Recent "Create with AI" jobs and their status (queued, running, ready to save, saved, failed). Checking also moves running jobs along.',
    inputSchema: {},
    annotations: { title: 'AI model jobs', readOnlyHint: true, openWorldHint: false },
  }, gated('list_ai_generations', async () => {
    if (!aiGenerationEnabled(shop)) return fail("Create with AI isn't turned on for this store.")
    const rows = await listGenerations(prisma, shop)
    return ok({
      generations: rows.map((row) => {
        const g = toClientGeneration(row)
        return {
          generationId: g.id,
          status: g.status,
          product: g.productTitle,
          productId: row.productId ?? null,
          error: g.error,
          retriesLeft: g.retriesLeft,
          modelId: g.modelAssetId ?? null,
          createdAt: g.createdAt,
        }
      }),
    })
  }))

  // ---------------------------------------------------------------- write

  server.registerTool('map_model_to_product', {
    title: 'Add try-on to a product',
    description: "Put a 3D model on a product so shoppers can try it on, or change the model it uses. A new product counts toward the plan's product limit. Optionally limit try-on to some variants.",
    inputSchema: {
      productId: z.string().describe('Product id (gid://shopify/Product/... or the number).'),
      modelId: z.string().describe('Model id from list_models.'),
      variantIds: z.array(z.string()).max(250).optional()
        .describe('ProductVariant GIDs try-on is for. Leave out to keep the current setting (all variants for a new product).'),
    },
    annotations: { title: 'Add try-on to a product', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, gated('map_model_to_product', async ({ productId, modelId, variantIds }) => {
    const gid = toProductGid(productId)
    if (!gid) return fail('That is not a product id.')
    const result = await handleProductAction({
      request: formRequest({
        intent: 'map',
        productId: gid,
        modelAssetId: modelId,
        variantIds: Array.isArray(variantIds) ? JSON.stringify(variantIds) : undefined,
      }),
      admin,
      shop,
    })
    if (result?.error) return fail(result.error, result.error.includes('limit') ? { pricingUrl: pricingUrlFor(shop) } : {})
    return ok({ productId: gid, modelId, mapped: true, next: 'Use get_preview_link to see it, and make sure the Try-On block or app embed is on in the theme.' })
  }))

  server.registerTool('remove_tryon_from_product', {
    title: 'Remove try-on from a product',
    description: 'Take try-on off a product. Shoppers stop seeing the Try-On button there. The 3D model is kept.',
    inputSchema: { productId: z.string().describe('Product id (gid://shopify/Product/... or the number).') },
    annotations: { title: 'Remove try-on from a product', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, gated('remove_tryon_from_product', async ({ productId }) => {
    const gid = toProductGid(productId)
    if (!gid) return fail('That is not a product id.')
    const existing = await prisma.productMapping.findUnique({ where: { shop_productId: { shop, productId: gid } } })
    if (!existing) return fail("This product doesn't have try-on.")
    const result = await handleProductAction({ request: formRequest({ intent: 'unmap', productId: gid }), admin, shop })
    if (result?.error) return fail(result.error)
    return ok({ productId: gid, removed: true })
  }))

  server.registerTool('set_model_size', {
    title: 'Set model size',
    description: `Change how big one model looks on shoppers' faces, from ${MODEL_SIZE_MIN} to ${MODEL_SIZE_MAX} (1 = automatic fit). Applies to every product using the model.`,
    inputSchema: {
      modelId: z.string().describe('Model id from list_models.'),
      size: z.number().describe(`Size multiplier, ${MODEL_SIZE_MIN} to ${MODEL_SIZE_MAX}; 1 is the automatic fit.`),
    },
    annotations: { title: 'Set model size', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, gated('set_model_size', async ({ modelId, size }) => {
    const value = parseModelSize(size)
    if (value === null) return fail(`Size must be between ${MODEL_SIZE_MIN} and ${MODEL_SIZE_MAX}.`)
    const { count } = await prisma.modelAsset.updateMany({ where: { id: String(modelId), shop }, data: { sizeMultiplier: value } })
    if (count === 0) return fail('That model no longer exists.')
    return ok({ modelId, size: value })
  }))

  server.registerTool('start_ai_model', {
    title: 'Create a 3D model with AI',
    description: "Starts building a 3D model from 3 or 4 of a product's own photos (front and sides work best). It takes several minutes. Saving the result uses one AI model from the plan's allowance, and each start counts toward the daily and weekly limits.",
    inputSchema: {
      productId: z.string().describe('Product id (gid://shopify/Product/... or the number).'),
      imageIds: z.array(z.string()).min(3).max(4).optional()
        .describe('3 or 4 photo ids from list_product_photos. Leave out to use the first 4 photos (or 3 if it has 3).'),
    },
    annotations: { title: 'Create a 3D model with AI', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, gated('start_ai_model', async ({ productId, imageIds }) => {
    if (!aiGenerationEnabled(shop)) return fail("Create with AI isn't turned on for this store.")
    const gid = toProductGid(productId)
    if (!gid) return fail('That is not a product id.')
    const { planName } = await plan()
    try {
      // Refuse before any photo is copied, as the admin does.
      await assertCanStartGeneration(prisma, shop, undefined, planName)
      let chosen = imageIds
      if (!chosen) {
        const product = await fetchProductImages(admin, gid)
        if (product.images.length < 3) {
          return fail('This product has fewer than 3 photos. Add front and side photos in Shopify first.', { photos: product.images.length })
        }
        chosen = product.images.slice(0, 4).map((image) => image.id)
      }
      const generation = await generateFromProduct({
        admin,
        shop,
        shopGid: await shopGidFor(admin),
        planName,
        productId: gid,
        imageIds: chosen,
      })
      const g = toClientGeneration(generation)
      return ok({ generationId: g.id, status: g.status, productId: gid, imageIds: chosen, next: 'Check with list_ai_generations in a few minutes, then save_ai_model when it is ready.' })
    } catch (error) {
      return generationError(error, planName, shop)
    }
  }))

  server.registerTool('save_ai_model', {
    title: 'Save an AI model',
    description: 'Save a finished ("ready") AI model to the store\'s models. This uses one AI model from the plan\'s allowance. By default it is also put on the product its photos came from.',
    inputSchema: {
      generationId: z.string().describe('Generation id from list_ai_generations.'),
      addToProduct: z.boolean().optional().describe('Put the model on its product (default true).'),
    },
    annotations: { title: 'Save an AI model', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, gated('save_ai_model', async ({ generationId, addToProduct }) => {
    if (!aiGenerationEnabled(shop)) return fail("Create with AI isn't turned on for this store.")
    const { planName } = await plan()
    try {
      const saved = await saveGeneration(prisma, { shop, generationId: String(generationId), planName })
      let mapping = null
      if (saved.productId && addToProduct !== false) {
        mapping = await addGeneratedModelToProduct({
          prisma,
          admin,
          shop,
          planName,
          productId: saved.productId,
          productHandle: saved.productHandle,
          modelAssetId: saved.assetId,
        })
      }
      return ok({ modelId: saved.assetId, productId: saved.productId ?? null, addedToProduct: mapping })
    } catch (error) {
      return generationError(error, planName, shop)
    }
  }))

  server.registerTool('discard_ai_model', {
    title: 'Discard an AI model',
    description: 'Throw away an AI model job that has not been saved. Discarding does not use the allowance.',
    inputSchema: { generationId: z.string().describe('Generation id from list_ai_generations.') },
    annotations: { title: 'Discard an AI model', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, gated('discard_ai_model', async ({ generationId }) => {
    if (!aiGenerationEnabled(shop)) return fail("Create with AI isn't turned on for this store.")
    try {
      await discardGeneration(prisma, shop, String(generationId))
      return ok({ generationId, discarded: true })
    } catch (error) {
      return generationError(error, null, shop)
    }
  }))

  return server
}
