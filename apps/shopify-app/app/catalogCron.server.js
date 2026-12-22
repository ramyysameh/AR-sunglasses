import { syncCatalogItems } from './tryonCatalog.server.js'

export const CATALOG_CURSOR = 'catalog-sync'
// The route's maxDuration is 60 s; stop starting new shops after ~50 s so the
// response and the cursor write fit inside it.
export const BUDGET_MS = 50_000

/**
 * Daily sweep: for every shop that has try-on products and an offline session,
 * re-read all its mapped products into the catalog and drop catalog rows whose
 * product is no longer mapped. Shops run in alphabetical order; when the time
 * budget runs out the last finished shop is saved in CronCursor and the next
 * call resumes after it. The first run therefore backfills the whole catalog.
 */
export async function runCatalogSync({ prisma, getAdmin, now = Date.now, budgetMs = BUDGET_MS, sync = syncCatalogItems }) {
  const started = now()

  // Shops with try-on products, plus shops that still have catalog rows but no
  // mapping left (the merchant removed their last one) so those rows get pruned.
  // Only shops with an offline session: an uninstalled shop's rows are left
  // alone -- search already excludes them and shop/redact purges them later.
  const mappedShops = await prisma.productMapping.findMany({ distinct: ['shop'], select: { shop: true } })
  const catalogShops = await prisma.tryonCatalogItem.findMany({ distinct: ['shop'], select: { shop: true } })
  const names = [...new Set([...mappedShops, ...catalogShops].map((r) => r.shop))]
  const sessions = names.length
    ? await prisma.session.findMany({ where: { isOnline: false, shop: { in: names } }, distinct: ['shop'], select: { shop: true } })
    : []
  const withSession = new Set(sessions.map((r) => r.shop))
  const all = names.filter((s) => withSession.has(s)).sort()

  // Opted-out shops: no Admin call, no sync, and any rows they still have go.
  const optedOut = new Set(
    (await prisma.shopSetting.findMany({ where: { listedInAgentSearch: false }, select: { shop: true } })).map((r) => r.shop),
  )

  const cursor = (await prisma.cronCursor.findUnique({ where: { name: CATALOG_CURSOR } }))?.value ?? null
  const queue = cursor ? all.filter((s) => s > cursor) : all

  let shopsDone = 0
  let upserted = 0
  let deleted = 0
  let errors = 0
  let last = null

  for (const shop of queue) {
    if (shopsDone > 0 && now() - started >= budgetMs) break
    try {
      if (optedOut.has(shop)) {
        deleted += (await prisma.tryonCatalogItem.deleteMany({ where: { shop } })).count
        shopsDone++
        last = shop
        continue
      }
      const mappedIds = async () =>
        (await prisma.productMapping.findMany({ where: { shop }, select: { productId: true } })).map((r) => r.productId)
      const before = await mappedIds()
      if (before.length === 0) {
        // Nothing mapped any more: clear the shop's rows, no Admin call needed.
        deleted += (await prisma.tryonCatalogItem.deleteMany({ where: { shop } })).count
      } else {
        const { admin } = await getAdmin(shop)
        const result = await sync(admin, prisma, shop, before)
        upserted += result.upserted
        deleted += result.deleted
        // Re-read after the sync: a product mapped while it ran must keep its row.
        const fresh = await mappedIds()
        deleted += (await prisma.tryonCatalogItem.deleteMany({ where: { shop, productId: { notIn: fresh } } })).count
      }
    } catch (error) {
      errors++
      console.error('catalog sweep failed for shop', shop, error)
    }
    shopsDone++
    last = shop
  }

  const shopsLeft = queue.length - shopsDone
  if (shopsLeft > 0) {
    await prisma.cronCursor.upsert({
      where: { name: CATALOG_CURSOR },
      create: { name: CATALOG_CURSOR, value: last },
      update: { value: last },
    })
  } else {
    await prisma.cronCursor.deleteMany({ where: { name: CATALOG_CURSOR } })
  }

  return { shopsDone, shopsLeft, upserted, deleted, errors }
}
