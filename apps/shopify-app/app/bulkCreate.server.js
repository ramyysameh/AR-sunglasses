import { PREVIEW_PLAN, getAdminPlan } from './billing.server.js'
import { tagged } from './errors.server.js'
import { createFromImported, deletePhotos, shopGidFor } from './generationActions.server.js'
import { discardGeneration, freeSlots, getAllowance, remainingStarts } from './generations.server.js'
import { chooseModelPhotos } from './modelPhotoChoice.js'
import { fetchBulkProduct, importProductPhotos } from './productPhotos.server.js'

/**
 * "Create in bulk": 3D models for a large part of the catalogue
 * (docs/superpowers/specs/2026-12-26-bulk-create-and-tryon-analytics-design.md).
 *
 * A BulkItem is one product in the batch: waiting -> starting -> started, or
 * failed. Once started, its ModelGeneration says how far it is. pumpBulk moves
 * waiting products forward while the shop has free slots; it is called when a
 * model finishes (webhooks.openai), while the page is open, and by a daily cron.
 */

export const MAX_BATCH = 500
export const MAX_ATTEMPTS = 3
const PARALLEL = 3
const STUCK_MS = 5 * 60 * 1000
const MIN_PHOTOS = 3
const PRODUCT_GID = /^gid:\/\/shopify\/Product\/\d+$/

const CANDIDATE_FIELDS = `
  nodes {
    id
    title
    handle
    status
    media(first: 8) {
      nodes {
        id
        mediaContentType
        ... on MediaImage { image { thumbnail: url(transform: { maxWidth: 120, maxHeight: 120 }) } }
      }
    }
  }
  pageInfo { hasNextPage endCursor }`

export const CATALOGUE_QUERY = `#graphql
  query BulkCatalogue($after: String) {
    products(first: 50, after: $after, query: "status:active", sortKey: TITLE) {${CANDIDATE_FIELDS}
    }
  }`

export const COLLECTION_QUERY = `#graphql
  query BulkCollection($id: ID!, $after: String) {
    collection(id: $id) {
      products(first: 50, after: $after) {${CANDIDATE_FIELDS}
      }
    }
  }`

/**
 * One page of products to choose from. `status` is ready, or why the product
 * cannot be ticked: has_tryon, in_batch, in_progress (an unsaved model made
 * outside the batch, so nobody pays for the same product twice), few_photos.
 */
export async function readCandidates(prisma, admin, { shop, collectionId = null, cursor = null }) {
  const res = collectionId
    ? await admin.graphql(COLLECTION_QUERY, { variables: { id: collectionId, after: cursor } })
    : await admin.graphql(CATALOGUE_QUERY, { variables: { after: cursor } })
  const body = await res.json()
  if (!body?.data) throw new Error('catalogue lookup failed')
  if (collectionId && !body.data.collection) throw tagged('COLLECTION_NOT_FOUND', `collection ${collectionId} not found`)
  const connection = collectionId ? body.data.collection.products : body.data.products
  if (!connection) throw new Error('catalogue lookup failed')

  const nodes = connection.nodes.filter((node) => node.status === 'ACTIVE')
  const ids = nodes.map((node) => node.id)
  const [mappings, batch, unsaved] = await Promise.all([
    prisma.productMapping.findMany({ where: { shop, productId: { in: ids } }, select: { productId: true } }),
    itemsWithState(prisma, shop, { productId: { in: ids } }),
    prisma.modelGeneration.findMany({
      where: { shop, productId: { in: ids }, status: { in: ['queued', 'running', 'collecting', 'ready', 'saving'] } },
    }),
  ])
  const mapped = new Set(mappings.map((row) => row.productId))
  const inProgress = new Set(unsaved.map((row) => row.productId))
  const inBatch = new Set(batch.filter((entry) => isActive(entry.state)).map((entry) => entry.item.productId))

  return {
    products: nodes.map((node) => {
      const images = node.media.nodes.filter((media) => media.mediaContentType === 'IMAGE' && media.image)
      let status = 'ready'
      if (inBatch.has(node.id)) status = 'in_batch'
      else if (mapped.has(node.id)) status = 'has_tryon'
      else if (inProgress.has(node.id)) status = 'in_progress'
      else if (images.length < MIN_PHOTOS) status = 'few_photos'
      return { productId: node.id, title: node.title, handle: node.handle, imageUrl: images[0]?.image.thumbnail ?? null, status }
    }),
    nextCursor: connection.pageInfo?.hasNextPage ? connection.pageInfo.endCursor : null,
  }
}

// What the merchant can do with a product in the batch, from its item and the
// newest generation of its photo set (a retry on the Workspace adds a new one).
function stateOf(item, generation) {
  if (item.status === 'failed') return 'failed'
  if (item.status !== 'started') return item.status === 'starting' ? 'making' : 'waiting'
  switch (generation?.status) {
    case 'queued':
    case 'running':
    case 'collecting':
      return 'making'
    case 'ready':
      return 'review'
    case 'saving':
    case 'saved':
      return 'saved'
    case 'failed':
      return 'failed'
    default:
      return 'gone' // discarded, or removed after 30 days
  }
}

// Which step a product that is being made has reached (makingText words it).
function stepOf(item, generation) {
  if (item.status === 'starting') return 'photos'
  if (generation.status === 'collecting') return 'finishing'
  return generation.startedAt ? 'building' : 'queued'
}

const minutesSince = (date) => (date ? Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 60_000)) : 0)

const isActive = (state) => ['waiting', 'making', 'review'].includes(state)

async function itemsWithState(prisma, shop, where = {}) {
  const items = await prisma.bulkItem.findMany({ where: { shop, ...where }, orderBy: { createdAt: 'asc' } })
  const ids = items.map((item) => item.generationId).filter(Boolean)
  const linked = ids.length ? await prisma.modelGeneration.findMany({ where: { shop, id: { in: ids } } }) : []
  const setOf = new Map(linked.map((row) => [row.id, row.photoSetId]))
  const sets = [...new Set(setOf.values())]
  const attempts = sets.length ? await prisma.modelGeneration.findMany({ where: { shop, photoSetId: { in: sets } } }) : []
  const newest = new Map()
  for (const row of attempts) {
    const seen = newest.get(row.photoSetId)
    if (!seen || row.createdAt > seen.createdAt) newest.set(row.photoSetId, row)
  }
  return items.map((item) => {
    const generation = newest.get(setOf.get(item.generationId)) ?? null
    return { item, generation, state: stateOf(item, generation) }
  })
}

const text = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null)

/** Put products in the batch. Returns at once; pumpBulk does the work. */
export async function startBatch(prisma, { shop, planName, items }) {
  if (planName === PREVIEW_PLAN) throw tagged('NO_PLAN', 'bulk creation needs a plan')
  const valid = Array.isArray(items) && items.length > 0 && items.length <= MAX_BATCH &&
    items.every((item) => typeof item?.productId === 'string' && PRODUCT_GID.test(item.productId))
  if (!valid) throw tagged('BAD_BULK_PRODUCTS', `choose 1 to ${MAX_BATCH} products`)
  const wanted = [...new Map(items.map((item) => [item.productId, item])).values()]

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shop}))`
    const existing = await itemsWithState(tx, shop)
    const active = new Set(existing.filter((entry) => isActive(entry.state)).map((entry) => entry.item.productId))
    const fresh = wanted.filter((item) => !active.has(item.productId))

    // On a plan with an allowance, don't queue models that could never be
    // saved: what is left, less everything unsaved or still to come.
    const allowance = await getAllowance(tx, shop, planName)
    let room = Infinity
    if (!allowance.unlimited) {
      const unsaved = await tx.modelGeneration.count({
        where: { shop, status: { in: ['queued', 'running', 'collecting', 'ready'] } },
      })
      const waiting = existing.filter((entry) => ['waiting', 'starting'].includes(entry.item.status)).length
      room = Math.max(0, allowance.freeRemaining - unsaved - waiting)
    }
    const queue = fresh.slice(0, room)
    if (queue.length) {
      await tx.bulkItem.deleteMany({ where: { shop, productId: { in: queue.map((item) => item.productId) } } })
      await tx.bulkItem.createMany({
        data: queue.map((item) => ({
          shop,
          productId: item.productId,
          productTitle: text(item.title, 255) ?? 'Product',
          productHandle: text(item.handle, 255),
          imageUrl: /^https:\/\/cdn\.shopify\.com\//.test(item.imageUrl) ? text(item.imageUrl, 1000) : null,
        })),
      })
    }
    return { queued: queue.length, alreadyQueued: wanted.length - fresh.length, overPlan: fresh.length - queue.length }
  }, { timeout: 20_000 })
}

// A crash between claiming a product and linking its generation leaves it
// "starting". If the generation was created after the claim, link it (never pay
// for the same product twice); otherwise give the product another try.
async function settleStuck(prisma, shop, now) {
  const stuck = await prisma.bulkItem.findMany({
    where: { shop, status: 'starting', claimedAt: { lt: new Date(now.getTime() - STUCK_MS) } },
  })
  for (const item of stuck) {
    const made = await prisma.modelGeneration.findFirst({
      where: { shop, productId: item.productId, createdAt: { gte: item.claimedAt } },
    })
    await prisma.bulkItem.updateMany({
      where: { id: item.id, status: 'starting' },
      data: made ? { status: 'started', generationId: made.id, error: null } : afterFailedAttempt(item.attempts),
    })
  }
}

const afterFailedAttempt = (attempts) => (attempts >= MAX_ATTEMPTS
  ? { status: 'failed', error: 'START_FAILED' }
  : { status: 'waiting' })

const PAUSE_CODES = new Set(['DAILY_LIMIT', 'WEEKLY_LIMIT', 'ALLOWANCE_USED', 'FREE_MODEL_USED'])
// Refusals that are about this product, so another try would end the same way.
const PRODUCT_CODES = { BAD_PHOTOS: 'TOO_FEW_PHOTOS', PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND', BAD_PHOTO: 'BAD_PHOTO' }

/** Start one claimed product. Returns { started } or { paused: code }. */
async function startItem(prisma, { shop, admin, shopGid, planName, item, attempts }) {
  const set = (data) => prisma.bulkItem.updateMany({ where: { id: item.id, status: 'starting' }, data })
  try {
    const product = await fetchBulkProduct(admin, item.productId)
    const photos = chooseModelPhotos(product.images, product.variantImageIds)
    if (photos.length === 0) throw tagged('BAD_PHOTOS', 'fewer than 3 different photos')
    const imported = await importProductPhotos({ admin, shop, productId: item.productId, imageIds: photos.map((photo) => photo.id) })
    const generation = await createFromImported({ shop, shopGid, planName, imported })
    if (generation.status === 'failed' && generation.error === 'start_failed') {
      // OpenAI was never reached (an outage, or no credit). Drop the row so it
      // doesn't use up the daily cap, and stop: the next product would fail too.
      await prisma.modelGeneration.deleteMany({ where: { id: generation.id, status: 'failed', error: 'start_failed' } })
      await deletePhotos(imported.photoRefs)
      await set(afterFailedAttempt(attempts))
      return { paused: 'PROVIDER' }
    }
    await set({
      status: 'started', generationId: generation.id, error: null,
      productTitle: imported.title, productHandle: imported.handle ?? null,
    })
    return { started: true }
  } catch (error) {
    if (PAUSE_CODES.has(error?.code)) {
      await set({ status: 'waiting', attempts: attempts - 1 })
      return { paused: error.code }
    }
    if (PRODUCT_CODES[error?.code]) {
      await set({ status: 'failed', error: PRODUCT_CODES[error.code] })
      return {}
    }
    console.error('Bulk creation: product did not start', item.productId, error)
    await set(afterFailedAttempt(attempts))
    return { failedAttempt: true }
  }
}

/**
 * Move the batch forward: start waiting products, a few at a time, until the
 * shop's slots are full, a cap is reached, nothing waits, or `budgetMs` is up.
 * Safe to run twice at once: a product is claimed before any work is done.
 * @returns {Promise<{started: number, paused: string|null}>}
 */
export async function pumpBulk(prisma, { shop, admin, planName = undefined, now = () => new Date(), budgetMs = 35_000 }) {
  const begun = now().getTime()
  await settleStuck(prisma, shop, now())
  let started = 0
  let shopGid = null
  while (now().getTime() - begun < budgetMs) {
    const waiting = await prisma.bulkItem.findMany({ where: { shop, status: 'waiting' }, orderBy: { createdAt: 'asc' }, take: PARALLEL })
    if (waiting.length === 0) break
    planName ??= (await getAdminPlan(admin, shop)).planName
    if (planName === PREVIEW_PLAN) return { started, paused: 'NO_PLAN' }
    const [slots, limits] = await Promise.all([freeSlots(prisma, shop), remainingStarts(prisma, shop, now())])
    if (limits.remaining <= 0) return { started, paused: limits.code }
    const batch = waiting.slice(0, Math.min(slots, limits.remaining))
    if (batch.length === 0) break
    shopGid ??= await shopGidFor(admin)

    const claimed = []
    for (const item of batch) {
      const attempts = item.attempts + 1
      const { count } = await prisma.bulkItem.updateMany({
        where: { id: item.id, status: 'waiting' },
        data: { status: 'starting', claimedAt: now(), attempts },
      })
      if (count > 0) claimed.push({ item, attempts })
    }
    const results = await Promise.all(claimed.map((claim) => startItem(prisma, { shop, admin, shopGid, planName, ...claim })))
    started += results.filter((result) => result.started).length
    const paused = results.find((result) => result.paused)?.paused
    if (paused) return { started, paused }
    // An unexpected error (storage, database, Shopify) is likely to hit the next
    // product too; leave the retry to the next call instead of looping on it.
    if (results.some((result) => result.failedAttempt)) break
  }
  return { started, paused: null }
}

/** True when the shop has products still to start. Cheap; call it before getting an Admin API client. */
export async function hasWaiting(prisma, shop) {
  return (await prisma.bulkItem.count({ where: { shop, status: { in: ['waiting', 'starting'] } } })) > 0
}

const GROUPS = ['waiting', 'making', 'review', 'saved', 'failed']

/** Everything the page shows: counts, why it is paused, and one page of one group. */
export async function bulkOverview(prisma, { shop, planName, group = 'review', page = 0, pageSize = 12 }) {
  const entries = (await itemsWithState(prisma, shop)).filter((entry) => entry.state !== 'gone')
  const of = (state) => entries.filter((entry) => entry.state === state)
  const counts = Object.fromEntries(GROUPS.map((state) => [state, of(state).length]))
  const shown = of(GROUPS.includes(group) ? group : 'review')
  const pages = Math.max(1, Math.ceil(shown.length / pageSize))
  const current = Math.min(Math.max(0, Math.trunc(page) || 0), pages - 1)

  let paused = null
  if (counts.waiting > 0) {
    if (planName === PREVIEW_PLAN) paused = 'NO_PLAN'
    else {
      const { remaining, code } = await remainingStarts(prisma, shop)
      if (remaining <= 0) paused = code
    }
  }
  return {
    counts,
    paused,
    page: current,
    pages,
    reviewIds: of('review').map((entry) => entry.generation.id),
    items: shown.slice(current * pageSize, (current + 1) * pageSize).map(({ item, generation, state }) => ({
      id: item.id,
      productId: item.productId,
      title: item.productTitle,
      imageUrl: item.imageUrl,
      state,
      error: item.error ?? (state === 'failed' ? generation?.error ?? null : null),
      generationId: generation?.id ?? null,
      previewUrl: state === 'review' ? `/generations/${generation.id}.glb` : null,
      ...(state === 'making' && { step: stepOf(item, generation), minutes: minutesSince(generation?.startedAt) }),
    })),
  }
}

export async function cancelWaiting(prisma, shop) {
  return (await prisma.bulkItem.deleteMany({ where: { shop, status: 'waiting' } })).count
}

/**
 * Put products back in the queue with fresh photos: every failed one, or the
 * one the merchant named (failed, or ready but not good enough).
 */
export async function retryItems(prisma, shop, itemId = null) {
  const entries = await itemsWithState(prisma, shop, itemId ? { id: itemId } : {})
  let count = 0
  for (const { item, generation, state } of entries) {
    if (state !== 'failed' && !(itemId && state === 'review')) continue
    // Only a result nobody saved in the meantime may be thrown away.
    if (state === 'review') await discardGeneration(prisma, shop, generation.id)
    const changed = await prisma.bulkItem.updateMany({
      where: { id: item.id, status: item.status },
      data: { status: 'waiting', error: null, attempts: 0, generationId: null, claimedAt: null },
    })
    count += changed.count
  }
  return count
}

/** Tidy up: drop saved, failed and discarded products from the list. Models are not touched. */
export async function clearFinished(prisma, shop) {
  const done = (await itemsWithState(prisma, shop)).filter((entry) => !isActive(entry.state)).map((entry) => entry.item.id)
  if (done.length === 0) return 0
  return (await prisma.bulkItem.deleteMany({ where: { shop, id: { in: done } } })).count
}

/**
 * Daily safety net: picks up batches that stopped at a daily or weekly cap, or
 * whose last webhook was lost. Each started model then starts the next one.
 */
export async function resumeAllBulk(prisma, { getAdmin, now = Date.now, budgetMs = 45_000, pump = pumpBulk }) {
  const begun = now()
  const shops = (await prisma.bulkItem.groupBy({ by: ['shop'], where: { status: { in: ['waiting', 'starting'] } } })).map((row) => row.shop)
  let started = 0
  let errors = 0
  for (const shop of shops) {
    const left = budgetMs - (now() - begun)
    if (left <= 0) break
    try {
      const { admin } = await getAdmin(shop)
      started += (await pump(prisma, { shop, admin, budgetMs: Math.min(left, 15_000) })).started
    } catch (error) {
      errors += 1
      console.error('Bulk creation: daily resume failed', shop, error)
    }
  }
  return { shops: shops.length, started, errors }
}
