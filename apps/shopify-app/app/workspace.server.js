import QRCode from 'qrcode'
import prisma from './db.server.js'
import { freeModelUsedFor } from './generations.server.js'
import { themeEditorUrl, embedActivationUrl, previewUrl } from './adminLinks.server.js'
import { getAdminPlan, pricingUrlFor } from './billing.server.js'
import { signPreviewToken } from './previewToken.server.js'
import { listMappings } from './models.server.js'
import { planUsage } from './planUsage.server.js'
import { fetchProductsByIds } from './products.server.js'
import { shopperLinkUrl } from './shopperLink.js'
import { tryonPageVisits30d } from './tryonPageVisits.server.js'
import { publishMappings } from './tryonMetafield.server.js'
import { isOnTheme, productStatus } from './tryonStatus.server.js'
import { getAgentListing } from './agentListing.server.js'
import {
  normalizeWorkspaceStatus,
  setupSteps,
  sortWorkspaceMappings,
  workspaceCounts,
  workspaceGuide,
} from './workspaceState.js'

// The pure helpers live in workspaceState.js (the browser uses them too);
// re-exported so existing server imports keep working.
export { normalizeWorkspaceStatus, setupSteps, sortWorkspaceMappings, workspaceCounts, workspaceGuide }

// The server refuses a new free model once the claim is consumed or the shop
// has any real generation (a shop that lapsed from a paid plan wrote no claim),
// which is not the same as "an AI model was saved". Best-effort: a failed read
// must not take the Workspace down, so it reads as "not used".
async function isFreeModelConsumed(shop) {
  try {
    return await freeModelUsedFor(prisma, shop)
  } catch (error) {
    console.error('free model claim read failed', error)
    return false
  }
}

// The public shopper page for a product, or null when the handle or shop is
// not usable (shopperLinkUrl throws on bad input).
function shopperLinkFor(shop, handle) {
  if (!handle) return null
  try {
    return shopperLinkUrl(shop, handle)
  } catch {
    return null
  }
}

export async function loadWorkspace({ admin, shop, engineUrl }) {
  // Unpaid shops get the full workspace on the Preview tier (one product).
  const { planName, paid, intro } = await getAdminPlan(admin, shop)

  const [rawMappings, assets, freeModelUsed, shopperVisits30d, listedInAgentSearch] = await Promise.all([
    listMappings(prisma, shop),
    prisma.modelAsset.findMany({ where: { shop }, orderBy: { createdAt: 'desc' } }),
    paid ? false : isFreeModelConsumed(shop),
    tryonPageVisits30d(prisma, shop),
    getAgentListing(prisma, shop),
  ])

  try {
    await publishMappings(admin, rawMappings.map((mapping) => ({
      productId: mapping.productId,
      variantIds: mapping.variantIds ?? [],
    })))
  } catch (error) {
    console.error('try-on metafield sync failed', error)
  }

  let products = new Map()
  try {
    products = await fetchProductsByIds(admin, rawMappings.map((mapping) => mapping.productId))
  } catch (error) {
    console.error('product enrichment failed', error)
  }

  const storeLive = rawMappings.some((mapping) => isOnTheme(mapping))
  const embedUrl = embedActivationUrl(shop)

  const enriched = await Promise.all(rawMappings.map(async (mapping) => {
    const merchantStatus = productStatus(mapping, { storeLive })
    const status = normalizeWorkspaceStatus(merchantStatus)
    const product = products.get(mapping.productId) ?? null
    const base = {
      ...mapping,
      product,
      modelAsset: mapping.modelAsset,
      status,
      merchantStatus,
      themeUrl: embedUrl,
      shopperLink: shopperLinkFor(shop, product?.handle ?? mapping.productHandle),
    }

    try {
      const url = previewUrl({
        engineUrl,
        shop,
        productId: mapping.productId,
        token: signPreviewToken({ shop, productId: mapping.productId }),
      })
      return {
        ...base,
        previewUrl: url,
        qr: await QRCode.toDataURL(url, { width: 220, margin: 1 }),
      }
    } catch (error) {
      console.error('preview URL/QR generation failed', error)
      return { ...base, previewUrl: null, qr: null }
    }
  }))

  const mappings = sortWorkspaceMappings(enriched)
  const usage = planUsage({ planName, used: mappings.length, shop })
  const handle = rawMappings.find((mapping) => mapping.productHandle)?.productHandle
    ?? enriched.find((mapping) => mapping.product?.handle)?.product.handle
  const storefrontUrl = handle ? `https://${shop}/products/${handle}` : `https://${shop}`

  return {
    assets,
    mappings,
    counts: workspaceCounts(mappings),
    usage,
    guide: workspaceGuide({ assets, mappings, usage, paid }),
    themeUrl: themeEditorUrl(shop),
    setup: setupSteps({ assets, mappings, storeLive, paid }),
    embedUrl,
    storefrontUrl,
    paid,
    // Half-price first-month plan state, or null: drives IntroPlanBanner.
    intro: intro ?? null,
    freeModelUsed,
    shopperVisits30d,
    listedInAgentSearch,
    pricingUrl: pricingUrlFor(shop),
  }
}
