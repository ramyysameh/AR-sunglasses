import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const SHOP = 'bulk-route.myshopify.com'
const h = vi.hoisted(() => ({ enabled: true, bulk: {}, advance: vi.fn(), list: vi.fn(), unauth: vi.fn(), cleanup: vi.fn() }))
vi.mock('../app/db.server.js', () => ({ default: {} }))
vi.mock('../app/shopify.server.js', () => ({
  authenticate: { admin: async () => ({ session: { shop: 'bulk-route.myshopify.com' }, admin: 'ADMIN' }) },
  unauthenticated: { admin: (...a) => h.unauth(...a) },
}))
vi.mock('../app/billing.server.js', () => ({ getAdminPlan: async () => ({ planName: 'Pro' }) }))
vi.mock('../app/modelGenerator.server.js', () => ({ unwrapWebhook: async () => ({ type: 'response.completed', data: { id: 'r1' } }) }))
vi.mock('../app/generations.server.js', () => ({
  aiGenerationEnabled: () => h.enabled, advanceByProviderJob: (...a) => h.advance(...a), listGenerations: (...a) => h.list(...a),
}))
vi.mock('../app/bulkCreate.server.js', () => {
  const names = ['bulkOverview', 'cancelWaiting', 'clearFinished', 'pumpBulk', 'readCandidates', 'retryItems', 'startBatch', 'hasWaiting', 'resumeAllBulk']
  return { MAX_BATCH: 500, ...Object.fromEntries(names.map((n) => [n, (...a) => h.bulk[n](...a)])) }
})

vi.mock('../app/tryonAnalytics.server.js', () => ({ cleanupVisitorDays: (...a) => h.cleanup(...a) }))

const api = await import('../app/routes/api.bulk.jsx')
const hook = await import('../app/routes/webhooks.openai.jsx')
const cron = await import('../app/routes/api.cron.daily.jsx')

const post = (fields) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return api.action({ request: new Request('https://x/api/bulk', { method: 'POST', body }) })
}
const webhook = () => hook.action({ request: new Request('https://x/webhooks/openai', { method: 'POST', body: '{}' }) })

beforeEach(() => {
  h.enabled = true
  h.bulk = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn(async () => ({}))), set: (t, k, v) => { t[k] = v; return true } })
  h.advance.mockReset().mockResolvedValue({ status: 'ready', shop: SHOP })
  h.list.mockReset().mockResolvedValue([])
  h.unauth.mockReset().mockResolvedValue({ admin: 'OFFLINE' })
  h.cleanup.mockReset().mockResolvedValue(3)
  process.env.CRON_SECRET = 'sekret'
})
afterEach(() => { delete process.env.CRON_SECRET })

describe('api.bulk', () => {
  it('starts a batch for the signed-in store', async () => {
    h.bulk.startBatch = vi.fn(async () => ({ queued: 1 }))
    const res = await post({ intent: 'start', items: '[{"productId":"p"}]' })
    expect(await res.json()).toEqual({ queued: 1 })
    expect(h.bulk.startBatch).toHaveBeenCalledWith(expect.anything(), { shop: SHOP, planName: 'Pro', items: [{ productId: 'p' }] })
  })
  it('words refusals and hides unexpected errors', async () => {
    h.bulk.startBatch = vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'NO_PLAN' }) })
    expect((await post({ intent: 'start', items: 'not json' })).status).toBe(402)
    h.bulk.startBatch = vi.fn(async () => { throw new Error('secret detail') })
    const res = await post({ intent: 'start', items: '[]' })
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('secret')
  })
  it('is off when AI models are off for the store', async () => {
    h.enabled = false
    expect((await post({ intent: 'cancel' })).status).toBe(404)
    expect((await api.loader({ request: new Request('https://x/api/bulk') })).status).toBe(404)
  })
  it('reads the catalogue or the overview', async () => {
    await api.loader({ request: new Request('https://x/api/bulk?catalogue=1&cursor=c') })
    expect(h.bulk.readCandidates).toHaveBeenCalledWith(expect.anything(), 'ADMIN', { shop: SHOP, collectionId: null, cursor: 'c' })
    await api.loader({ request: new Request('https://x/api/bulk?group=failed&page=2') })
    expect(h.bulk.bulkOverview).toHaveBeenCalledWith(expect.anything(), { shop: SHOP, planName: 'Pro', group: 'failed', page: 2 })
  })
})

describe('a finished model starts the next bulk product', () => {
  it('continues the batch of that store', async () => {
    h.bulk.hasWaiting = vi.fn(async () => true)
    expect((await webhook()).status).toBe(200)
    expect(h.bulk.pumpBulk).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ shop: SHOP, admin: 'OFFLINE' }))
  })
  it('does nothing without waiting products, or while the model is still running', async () => {
    h.bulk.hasWaiting = vi.fn(async () => false)
    await webhook()
    h.bulk.hasWaiting = vi.fn(async () => true)
    h.advance.mockResolvedValue({ status: 'running', shop: SHOP })
    await webhook()
    expect(h.unauth).not.toHaveBeenCalled()
  })
  it('still answers 200 when the batch cannot continue', async () => {
    h.bulk.hasWaiting = vi.fn(async () => true)
    h.unauth.mockRejectedValue(new Error('no session'))
    expect((await webhook()).status).toBe(200)
  })
})

describe('daily cron', () => {
  const call = (auth) => cron.loader({ request: new Request('https://x/c', { headers: auth ? { authorization: auth } : {} }) })
  it('needs the cron secret', async () => {
    expect((await call()).status).toBe(401)
    expect(h.bulk.resumeAllBulk).not.toHaveBeenCalled()
    expect((await call('Bearer sekret')).status).toBe(200)
    expect(h.bulk.resumeAllBulk).toHaveBeenCalled()
    expect(h.cleanup).toHaveBeenCalled()
  })
  it('resumes batches even when the visitor cleanup fails', async () => {
    h.cleanup.mockRejectedValue(new Error('db'))
    expect((await call('Bearer sekret')).status).toBe(200)
    expect(h.bulk.resumeAllBulk).toHaveBeenCalled()
  })
})
