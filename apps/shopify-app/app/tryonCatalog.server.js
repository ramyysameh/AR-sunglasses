// Our own copy of each try-on product's PUBLIC listing data, so agent search
// never has to call a shop's Admin API. Filled by syncCatalogItems.

const BATCH = 50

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

/** Store text goes to other agents: drop control chars and markup, collapse spaces, cap length. */
export function cleanStoreText(value, max) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<[^>]*>/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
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

function priceOf(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function rowFor(shop, node, storeName, scope) {
  const all = node.variants?.nodes ?? []
  const variants = scope.length ? all.filter((v) => scope.includes(v.id)) : all
  const prices = variants.map((v) => priceOf(v.price)).filter((p) => p !== null)
  const range = node.priceRangeV2
  const min = prices.length ? Math.min(...prices) : priceOf(range?.minVariantPrice?.amount)
  const max = prices.length ? Math.max(...prices) : priceOf(range?.maxVariantPrice?.amount)
  if (min === null || max === null) return null
  return {
    shop,
    productId: node.id,
    handle: cleanStoreText(node.handle, 255),
    title: cleanStoreText(node.title, 120),
    vendor: cleanStoreText(node.vendor, 60),
    productType: cleanStoreText(node.productType, 60),
    tags: cleanTags(node.tags),
    imageUrl: node.featuredImage?.url ?? null,
    minPrice: min.toFixed(2),
    maxPrice: max.toFixed(2),
    currency: range?.minVariantPrice?.currencyCode ?? '',
    available: variants.some((v) => v.availableForSale),
    onlineStoreUrl: node.onlineStoreUrl,
    storeName: storeName,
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
    if (!json?.data?.nodes) throw new Error('Admin API returned no data')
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
        node && node.status === 'ACTIVE' && node.onlineStoreUrl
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
