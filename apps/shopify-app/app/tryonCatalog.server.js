// Our own copy of each try-on product's PUBLIC listing data, so agent search
// never has to call a shop's Admin API. Filled by syncCatalogItems.

// 10 products x variants(first: 50) keeps the query under Shopify's 1000-point cost limit.
const BATCH = 10

const CATALOG_QUERY = `#graphql
  query TryonCatalogNodes($ids: [ID!]!) {
    shop { name }
    nodes(ids: $ids) {
      ... on Product {
        id
        handle
        title
        vendor
        productType
        tags
        status
        onlineStoreUrl
        featuredImage { url }
        priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount } }
        variants(first: 50) { nodes { id availableForSale price } }
      }
    }
  }`

const TAG_RE = /<[^>]*>|<[^>]*$/g

function stripMarkup(v) {
  return v.replace(TAG_RE, ' ')
}

/** Store text goes to other agents: drop control chars and markup, collapse spaces, cap length. */
export function cleanStoreText(value, max) {
  if (typeof value !== 'string') return ''
  let s = stripMarkup(value)
  // Decode the common entities, then strip again so "&lt;script&gt;" cannot survive as a tag.
  s = s
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, '&')
  s = stripMarkup(stripMarkup(s)).replace(/[<>]/g, '')
  s = s
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(s).slice(0, max).join('').trim()
}

export function cleanTags(tags) {
  if (!Array.isArray(tags)) return []
  const out = []
  for (const t of tags) {
    const c = cleanStoreText(t, 30)
    if (c && !out.includes(c)) out.push(c)
    if (out.length >= 10) break
  }
  return out
}

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function rowFor(shop, node, storeName, scope) {
  const all = node.variants?.nodes ?? []
  const range = node.priceRangeV2
  let min
  let max
  let available
  if (scope.length) {
    const variants = all.filter((v) => scope.includes(v.id))
    // None of the mapped variants exist any more: nothing to list.
    if (!variants.length) return null
    const prices = variants.map((v) => num(v.price)).filter((p) => p !== null)
    if (!prices.length) return null
    min = Math.min(...prices)
    max = Math.max(...prices)
    available = variants.some((v) => v.availableForSale)
  } else {
    min = num(range?.minVariantPrice?.amount)
    max = num(range?.maxVariantPrice?.amount)
    available = all.some((v) => v.availableForSale)
  }
  if (min === null || max === null) return null
  const image = node.featuredImage?.url
  return {
    shop,
    productId: node.id,
    handle: cleanStoreText(node.handle, 255),
    title: cleanStoreText(node.title, 120),
    vendor: cleanStoreText(node.vendor, 60),
    productType: cleanStoreText(node.productType, 60),
    tags: cleanTags(node.tags),
    imageUrl: typeof image === 'string' && image.startsWith('https://') ? image : null,
    minPrice: min.toFixed(2),
    maxPrice: max.toFixed(2),
    currency: range?.minVariantPrice?.currencyCode ?? '',
    available,
    onlineStoreUrl: node.onlineStoreUrl,
    storeName,
    syncedAt: new Date(),
  }
}

export async function deleteCatalogItems(prisma, shop, productIds) {
  if (!productIds?.length) return 0
  const { count } = await prisma.tryonCatalogItem.deleteMany({ where: { shop, productId: { in: productIds } } })
  return count
}

/**
 * Re-reads the products from the shop's Admin API and upserts (ACTIVE with a
 * storefront URL) or deletes their catalog rows. Throws only on Admin
 * transport failure.
 */
export async function syncCatalogItems(admin, prisma, shop, productIds) {
  let upserted = 0
  let deleted = 0
  const ids = [...new Set(productIds ?? [])]
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH)
    const response = await admin.graphql(CATALOG_QUERY, { variables: { ids: batch } })
    const json = await response.json()
    if (json?.errors?.length || !json?.data?.nodes) throw new Error('Admin API returned no data')
    const storeName = cleanStoreText(json.data.shop?.name, 80)

    const mappings = await prisma.productMapping.findMany({
      where: { shop, productId: { in: batch } },
      select: { productId: true, variantIds: true },
    })
    const scopeById = new Map(mappings.map((m) => [m.productId, m.variantIds ?? []]))

    const toDelete = []
    for (let j = 0; j < batch.length; j++) {
      const id = batch[j]
      const node = json.data.nodes[j]
      const row =
        node && node.status === 'ACTIVE' && typeof node.onlineStoreUrl === 'string' && node.onlineStoreUrl.startsWith('https://')
          ? rowFor(shop, { ...node, id }, storeName, scopeById.get(id) ?? [])
          : null
      if (!row) {
        toDelete.push(id)
        continue
      }
      const data = { ...row }
      delete data.shop
      delete data.productId
      await prisma.tryonCatalogItem.upsert({
        where: { shop_productId: { shop, productId: id } },
        create: row,
        update: data,
      })
      upserted++
    }
    deleted += await deleteCatalogItems(prisma, shop, toDelete)
  }
  return { upserted, deleted }
}
