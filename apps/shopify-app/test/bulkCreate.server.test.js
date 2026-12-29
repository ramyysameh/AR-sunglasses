import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createFakePrisma } from './helpers/fakePrisma.js'

const h = vi.hoisted(() => ({
  start: vi.fn(),
  importPhotos: vi.fn(),
  bulkImages: vi.fn(),
  deleteGlb: vi.fn(),
  prisma: null,
}))
vi.mock('../app/db.server.js', () => ({ default: new Proxy({}, { get: (_t, key) => h.prisma[key] }) }))
vi.mock('../app/modelGenerator.server.js', () => ({
  startGeneration: (...a) => h.start(...a),
  checkGeneration: vi.fn(),
  cancelGeneration: vi.fn(),
}))
vi.mock('../app/openAiUsage.server.js', () => ({ recordOpenAiUsage: vi.fn() }))
vi.mock('../app/calibration.server.js', () => ({ calibrateUpload: vi.fn() }))
vi.mock('../app/models.server.js', () => ({ saveCalibratedModel: vi.fn() }))
vi.mock('../app/storage.server.js', () => ({
  deleteModelGlb: (...a) => h.deleteGlb(...a),
  presignObjectRead: async (ref) => `https://signed/${ref}`,
  saveModelGlb: vi.fn(),
  readModelGlb: vi.fn(),
}))
vi.mock('../app/productPhotos.server.js', () => ({
  importProductPhotos: (...a) => h.importPhotos(...a),
  fetchBulkProduct: (...a) => h.bulkImages(...a),
}))

const { startBatch, pumpBulk, bulkOverview, cancelWaiting, retryItems, clearFinished, readCandidates, resumeAllBulk, MAX_ATTEMPTS } =
  await import('../app/bulkCreate.server.js')
const { LIMITS } = await import('../app/generations.server.js')

const SHOP = 'bulk-test.myshopify.com'
const gid = (n) => `gid://shopify/Product/${n}`
const items = (count, from = 1) => Array.from({ length: count }, (_, i) => ({ productId: gid(from + i), title: `Frame ${from + i}` }))
const ref = (n) => `generation-photos/${SHOP}/${String(n).padStart(8, '0')}-0000-0000-0000-000000000000.jpg`

let prisma
let admin
const pump = (extra = {}) => pumpBulk(prisma, { shop: SHOP, admin, planName: 'Pro', ...extra })

beforeEach(() => {
  prisma = createFakePrisma()
  h.prisma = prisma
  admin = { graphql: async () => Response.json({ data: { shop: { id: 'gid://shopify/Shop/7' } } }) }
  let job = 0
  h.start.mockReset().mockImplementation(async () => ({ providerJobId: `job-${++job}` }))
  h.deleteGlb.mockReset().mockResolvedValue(undefined)
  h.bulkImages.mockReset().mockImplementation(async (_admin, productId) => ({
    productId, title: `Title ${productId.split('/').pop()}`, handle: `h-${productId.split('/').pop()}`,
    images: [1, 2, 3, 4].map((n) => ({ id: `${productId}-m${n}`, url: `https://cdn.shopify.com/${productId}-${n}.jpg` })),
    variantImageIds: [],
  }))
  h.importPhotos.mockReset().mockImplementation(async ({ productId }) => ({
    photoRefs: [1, 2, 3].map(ref), productId, title: `Title ${productId.split('/').pop()}`, handle: 'h',
  }))
})

describe('startBatch', () => {
  it('queues 150 products at once without calling OpenAI', async () => {
    const result = await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(150) })
    expect(result).toEqual({ queued: 150, alreadyQueued: 0, overPlan: 0 })
    expect(prisma.bulkItem.rows).toHaveLength(150)
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not queue a product twice while it is still in the batch', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(3) })
    const result = await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(4) })
    expect(result).toEqual({ queued: 1, alreadyQueued: 3, overPlan: 0 })
  })

  it('queues a product again once its earlier model was discarded', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1) })
    await pump()
    prisma.modelGeneration.rows[0].status = 'discarded'
    expect(await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1) })).toMatchObject({ queued: 1 })
    expect(prisma.bulkItem.rows).toHaveLength(1)
    expect(prisma.bulkItem.rows[0]).toMatchObject({ status: 'waiting', generationId: null })
  })

  it('stops at what is left of the plan allowance, counting unsaved models', async () => {
    await prisma.modelGeneration.create({ data: { shop: SHOP, status: 'saved', photoSetId: 's' } })
    await prisma.modelGeneration.create({ data: { shop: SHOP, status: 'ready', photoSetId: 'r' } })
    const result = await startBatch(prisma, { shop: SHOP, planName: 'Starter', items: items(60) })
    expect(result).toEqual({ queued: 48, alreadyQueued: 0, overPlan: 12 })
  })

  it('refuses a store with no plan, bad input and oversized requests', async () => {
    await expect(startBatch(prisma, { shop: SHOP, planName: 'Preview', items: items(2) })).rejects.toMatchObject({ code: 'NO_PLAN' })
    for (const bad of [null, [], [{ productId: 'x' }], items(501)]) {
      await expect(startBatch(prisma, { shop: SHOP, planName: 'Pro', items: bad })).rejects.toMatchObject({ code: 'BAD_BULK_PRODUCTS' })
    }
  })
})

describe('pumpBulk', () => {
  it('fills the running slots and leaves the rest waiting', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(25) })
    const result = await pump()
    expect(result.started).toBe(LIMITS.running)
    expect(prisma.modelGeneration.rows.filter((r) => r.status === 'running')).toHaveLength(LIMITS.running)
    expect(await prisma.bulkItem.count({ where: { status: 'waiting' } })).toBe(15)
    // Nothing more fits, so a second call starts nothing.
    expect((await pump()).started).toBe(0)
  })

  it('works through the whole batch as models finish', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(120) })
    for (let i = 0; i < 40 && (await prisma.bulkItem.count({ where: { status: 'waiting' } })) > 0; i++) {
      await pump()
      for (const row of prisma.modelGeneration.rows) if (row.status === 'running') row.status = 'ready'
    }
    expect(prisma.modelGeneration.rows).toHaveLength(120)
    expect(new Set(prisma.modelGeneration.rows.map((r) => r.productId)).size).toBe(120)
  })

  it('marks a product with too few photos and carries on with the next', async () => {
    h.bulkImages.mockImplementationOnce(async (_a, productId) => ({ productId, title: 'Few', handle: 'few', images: [{ id: '1', url: 'a' }], variantImageIds: [] }))
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(2) })
    expect((await pump()).started).toBe(1)
    expect(prisma.bulkItem.rows[0]).toMatchObject({ status: 'failed', error: 'TOO_FEW_PHOTOS' })
    expect(prisma.bulkItem.rows[1]).toMatchObject({ status: 'started' })
  })

  it('stops at the daily cap and keeps the rest waiting', async () => {
    for (let i = 0; i < LIMITS.perDay - 2; i++) prisma.modelGeneration.rows.push({ id: `old-${i}`, shop: SHOP, status: 'discarded', createdAt: new Date(), autoRetried: false })
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(5) })
    const result = await pump()
    expect(result).toMatchObject({ started: 2, paused: expect.stringMatching(/_LIMIT$/) })
    expect(await prisma.bulkItem.count({ where: { status: 'waiting' } })).toBe(3)
    expect(prisma.bulkItem.rows.every((r) => r.error === null)).toBe(true)
  })

  it('pauses when OpenAI cannot be reached, without using up the daily cap', async () => {
    h.start.mockRejectedValue(new Error('insufficient_quota'))
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(30) })
    expect(await pump()).toMatchObject({ started: 0, paused: 'PROVIDER' })
    expect(h.start.mock.calls.length).toBeLessThanOrEqual(3)
    expect(prisma.modelGeneration.rows).toHaveLength(0)
    expect(h.deleteGlb).toHaveBeenCalled()
    expect(await prisma.bulkItem.count({ where: { status: 'waiting' } })).toBe(30)
  })

  it('gives up on a product after the last attempt', async () => {
    h.importPhotos.mockRejectedValue(new Error('storage down'))
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1) })
    for (let i = 0; i < MAX_ATTEMPTS; i++) await pump()
    expect(prisma.bulkItem.rows[0]).toMatchObject({ status: 'failed', error: 'START_FAILED', attempts: MAX_ATTEMPTS })
  })

  it('takes back a product left half-started by a crash, but not a fresh one', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(2) })
    Object.assign(prisma.bulkItem.rows[0], { status: 'starting', attempts: 1, claimedAt: new Date(Date.now() - 6 * 60_000) })
    Object.assign(prisma.bulkItem.rows[1], { status: 'starting', attempts: 1, claimedAt: new Date() })
    expect((await pump()).started).toBe(1)
    expect(prisma.bulkItem.rows.map((r) => r.status)).toEqual(['started', 'starting'])
  })

  it('links a generation a crashed run already created instead of making a second one', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1) })
    const claimedAt = new Date(Date.now() - 6 * 60_000)
    Object.assign(prisma.bulkItem.rows[0], { status: 'starting', attempts: 1, claimedAt })
    await prisma.modelGeneration.create({ data: { shop: SHOP, status: 'running', photoSetId: 'p', productId: gid(1), createdAt: new Date(claimedAt.getTime() + 5000) } })
    expect((await pump()).started).toBe(0)
    expect(prisma.bulkItem.rows[0]).toMatchObject({ status: 'started', generationId: prisma.modelGeneration.rows[0].id })
    expect(prisma.modelGeneration.rows).toHaveLength(1)
  })

  it('never starts the same product in two overlapping runs', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(6) })
    await Promise.all([pump(), pump(), pump()])
    expect(prisma.modelGeneration.rows.map((r) => r.productId).sort()).toEqual(items(6).map((i) => i.productId).sort())
  })

  it('does nothing for a store whose plan ended', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(2) })
    expect(await pump({ planName: 'Preview' })).toMatchObject({ started: 0, paused: 'NO_PLAN' })
    expect(await prisma.bulkItem.count({ where: { status: 'waiting' } })).toBe(2)
  })

  it('stops starting work when its time is up', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(9) })
    expect((await pump({ budgetMs: 0 })).started).toBe(0)
  })
})

describe('bulkOverview', () => {
  it('counts every product by what the merchant can do with it, and pages one group', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(16) })
    await pump()
    const rows = prisma.modelGeneration.rows
    rows[0].status = 'ready'
    rows[1].status = 'ready'
    rows[2].status = 'saved'
    Object.assign(rows[3], { status: 'failed', error: 'low_confidence' })
    rows[4].status = 'discarded'
    const view = await bulkOverview(prisma, { shop: SHOP, planName: 'Pro', group: 'review', page: 0, pageSize: 1 })
    expect(view.counts).toEqual({ waiting: 6, making: 5, review: 2, saved: 1, failed: 1 })
    expect(view.items).toHaveLength(1)
    expect(view.pages).toBe(2)
    expect(view.items[0]).toMatchObject({ state: 'review', previewUrl: `/generations/${rows[0].id}.glb`, title: 'Title 1' })
    expect(view.reviewIds).toEqual([rows[0].id, rows[1].id])
    expect(view.paused).toBe(null)
  })

  it('says which step each product being made has reached, and for how long', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(4) })
    await pump()
    const rows = prisma.modelGeneration.rows
    Object.assign(rows[0], { status: 'running', startedAt: new Date(Date.now() - 4.5 * 60_000) })
    Object.assign(rows[1], { status: 'queued', startedAt: null })
    rows[2].status = 'collecting'
    Object.assign(prisma.bulkItem.rows[3], { status: 'starting', generationId: null })
    const view = await bulkOverview(prisma, { shop: SHOP, planName: 'Pro', group: 'making' })
    expect(view.items.map(({ step, minutes }) => [step, minutes])).toEqual([['building', 4], ['queued', 0], ['finishing', 0], ['photos', 0]])
  })

  it('follows a model the merchant retried on the Workspace', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1) })
    await pump()
    const first = prisma.modelGeneration.rows[0]
    first.status = 'discarded'
    await prisma.modelGeneration.create({ data: { shop: SHOP, status: 'ready', photoSetId: first.photoSetId, createdAt: new Date(first.createdAt.getTime() + 1000) } })
    const view = await bulkOverview(prisma, { shop: SHOP, planName: 'Pro', group: 'review' })
    expect(view.counts.review).toBe(1)
    expect(view.items[0].generationId).toBe(prisma.modelGeneration.rows[1].id)
  })

  it('says why waiting products are not moving', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1) })
    expect((await bulkOverview(prisma, { shop: SHOP, planName: 'Preview' })).paused).toBe('NO_PLAN')
    for (let i = 0; i < LIMITS.perDay; i++) prisma.modelGeneration.rows.push({ id: `o${i}`, shop: SHOP, status: 'discarded', createdAt: new Date(), autoRetried: false })
    expect((await bulkOverview(prisma, { shop: SHOP, planName: 'Pro' })).paused).toMatch(/_LIMIT$/)
  })

  it('keeps stores apart', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(3) })
    const view = await bulkOverview(prisma, { shop: 'other.myshopify.com', planName: 'Pro' })
    expect(Object.values(view.counts).every((n) => n === 0)).toBe(true)
  })
})

describe('merchant actions', () => {
  it('cancels only what has not started', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(12) })
    await pump()
    expect(await cancelWaiting(prisma, SHOP)).toBe(2)
    expect(prisma.bulkItem.rows).toHaveLength(10)
  })

  it('puts failed products back in the queue', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(3) })
    await pump()
    Object.assign(prisma.modelGeneration.rows[0], { status: 'failed', error: 'timeout' })
    Object.assign(prisma.bulkItem.rows[1], { status: 'failed', error: 'TOO_FEW_PHOTOS', generationId: null })
    expect(await retryItems(prisma, SHOP)).toBe(2)
    expect(prisma.bulkItem.rows.slice(0, 2).every((r) => r.status === 'waiting' && r.attempts === 0 && r.generationId === null)).toBe(true)
    expect(prisma.bulkItem.rows[2].status).toBe('started')
  })

  it('redoes one model the merchant did not like, dropping the old result', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(2) })
    await pump()
    for (const row of prisma.modelGeneration.rows) Object.assign(row, { status: 'ready', glbRef: `generations/${row.id}.glb` })
    const itemId = prisma.bulkItem.rows[0].id
    expect(await retryItems(prisma, SHOP, itemId)).toBe(1)
    expect(prisma.modelGeneration.rows.map((r) => r.status)).toEqual(['discarded', 'ready'])
    expect(await retryItems(prisma, 'other.myshopify.com', prisma.bulkItem.rows[1].id)).toBe(0)
  })

  it('clears finished products and keeps the rest', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(4) })
    await pump()
    prisma.modelGeneration.rows[0].status = 'saved'
    prisma.modelGeneration.rows[1].status = 'discarded'
    Object.assign(prisma.modelGeneration.rows[2], { status: 'failed', error: 'timeout' })
    expect(await clearFinished(prisma, SHOP)).toBe(3)
    expect(prisma.bulkItem.rows).toHaveLength(1)
  })
})

describe('readCandidates', () => {
  const node = (n, { photos = 4, status = 'ACTIVE' } = {}) => ({
    id: gid(n), title: `P${n}`, handle: `p${n}`, status,
    media: { nodes: Array.from({ length: photos }, (_, i) => ({ id: `m${i}`, mediaContentType: 'IMAGE', image: { thumbnail: `t${i}` } })) },
  })
  const adminWith = (data) => ({ calls: [], async graphql(query, options) { this.calls.push({ query, options }); return Response.json({ data }) } })

  it('says which products are ready, already have try-on, are in the batch or lack photos', async () => {
    prisma.productMapping = { findMany: async () => [{ productId: gid(2) }] }
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(1, 3) })
    const a = adminWith({ products: { nodes: [node(1), node(2), node(3), node(4, { photos: 2 })], pageInfo: { hasNextPage: true, endCursor: 'c1' } } })
    const page = await readCandidates(prisma, a, { shop: SHOP })
    expect(page.products.map((p) => [p.title, p.status])).toEqual([['P1', 'ready'], ['P2', 'has_tryon'], ['P3', 'in_batch'], ['P4', 'few_photos']])
    expect(page.nextCursor).toBe('c1')
    expect(page.products[0].imageUrl).toBe('t0')
  })

  it('does not offer a product whose model is already being made on the Models page', async () => {
    prisma.productMapping = { findMany: async () => [] }
    await prisma.modelGeneration.create({ data: { shop: SHOP, status: 'ready', photoSetId: 'p', productId: gid(1) } })
    await prisma.modelGeneration.create({ data: { shop: SHOP, status: 'discarded', photoSetId: 'q', productId: gid(2) } })
    await prisma.modelGeneration.create({ data: { shop: 'other.myshopify.com', status: 'ready', photoSetId: 'r', productId: gid(2) } })
    const a = adminWith({ products: { nodes: [node(1), node(2)], pageInfo: { hasNextPage: false } } })
    expect((await readCandidates(prisma, a, { shop: SHOP })).products.map((p) => p.status)).toEqual(['in_progress', 'ready'])
  })

  it('reads one collection and leaves out products that are not active', async () => {
    prisma.productMapping = { findMany: async () => [] }
    const a = adminWith({ collection: { products: { nodes: [node(1), node(2, { status: 'DRAFT' })], pageInfo: { hasNextPage: false } } } })
    const page = await readCandidates(prisma, a, { shop: SHOP, collectionId: 'gid://shopify/Collection/9', cursor: 'c0' })
    expect(a.calls[0].options.variables).toMatchObject({ id: 'gid://shopify/Collection/9', after: 'c0' })
    expect(page).toMatchObject({ nextCursor: null })
    expect(page.products).toHaveLength(1)
  })

  it('reports a failed Shopify answer instead of an empty catalogue', async () => {
    prisma.productMapping = { findMany: async () => [] }
    await expect(readCandidates(prisma, adminWith(null), { shop: SHOP })).rejects.toThrow()
    await expect(readCandidates(prisma, adminWith({ collection: null }), { shop: SHOP, collectionId: 'gid://shopify/Collection/9' })).rejects.toMatchObject({ code: 'COLLECTION_NOT_FOUND' })
  })
})

describe('resumeAllBulk', () => {
  it('starts every store with waiting products and survives one that fails', async () => {
    await startBatch(prisma, { shop: SHOP, planName: 'Pro', items: items(2) })
    await startBatch(prisma, { shop: 'dead.myshopify.com', planName: 'Pro', items: items(2) })
    const seen = []
    const summary = await resumeAllBulk(prisma, {
      getAdmin: async (shop) => {
        if (shop.startsWith('dead')) throw new Error('uninstalled')
        return { admin }
      },
      pump: async (_p, { shop }) => { seen.push(shop); return { started: 2 } },
    })
    expect(seen).toEqual([SHOP])
    expect(summary).toEqual({ shops: 2, started: 2, errors: 1 })
  })
})
