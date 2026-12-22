import { describe, it, expect, vi, beforeEach } from 'vitest'

// DB-free: tryonConfig.billing.test.js is DB-backed; these cover the signed
// preview-token path with an in-memory db and stubbed config.
process.env.SHOPIFY_API_SECRET = 's3cret'
const shop = 'unpaid.myshopify.com'
const productId = 'gid://shopify/Product/9'
const seen = vi.fn()
let sub = null

vi.mock('../app/db.server.js', () => ({
  default: { shopSubscription: { findUnique: async () => sub } },
}))
vi.mock('../app/tryonConfig.server.js', () => ({
  getTryonConfig: async () => ({ modelUrl: '/models/x.glb', fitMetadata: {} }),
  recordTryonSeen: (...a) => seen(...a),
}))

const { loader } = await import('../app/routes/api.tryon-config.jsx')
const { signPreviewToken } = await import('../app/previewToken.server.js')

function req({ pt, src = 'preview', pid = productId } = {}) {
  const u = new URL('https://x/api/tryon-config')
  u.searchParams.set('shop', shop)
  u.searchParams.set('productId', pid)
  if (src) u.searchParams.set('src', src)
  if (pt) u.searchParams.set('pt', pt)
  return { request: new Request(u) }
}

beforeEach(() => { sub = null; seen.mockClear() })

describe('api.tryon-config preview token', () => {
  it('unpaid shop + valid pt -> 200, private no-store, no recordTryonSeen', async () => {
    const res = await loader(req({ pt: signPreviewToken({ shop, productId }) }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(seen).not.toHaveBeenCalled()
  })
  it('unpaid shop + src=preview without pt -> 402', async () => {
    expect((await loader(req())).status).toBe(402)
  })
  it('unpaid shop + pt for another product -> 402', async () => {
    const pt = signPreviewToken({ shop, productId: 'gid://shopify/Product/10' })
    expect((await loader(req({ pt }))).status).toBe(402)
  })
  it('expired pt -> 402', async () => {
    const pt = signPreviewToken({ shop, productId, now: Date.now() - 2 * 86_400_000 })
    expect((await loader(req({ pt }))).status).toBe(402)
  })
  it('paid shop response is unchanged (no private header, seen recorded for storefront)', async () => {
    sub = { shop, planName: 'Starter', status: 'ACTIVE' }
    const res = await loader(req({ src: null }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBeNull()
    expect(seen).toHaveBeenCalledTimes(1)
  })
  it('paid shop + src=page (public shopper page) is served but never recorded as a theme sighting', async () => {
    sub = { shop, planName: 'Starter', status: 'ACTIVE' }
    const res = await loader(req({ src: 'page' }))
    expect(res.status).toBe(200)
    expect(seen).not.toHaveBeenCalled()
  })
  it('paid shop ignores pt and keeps normal behaviour', async () => {
    sub = { shop, planName: 'Starter', status: 'ACTIVE' }
    const res = await loader(req({ pt: signPreviewToken({ shop, productId }) }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBeNull()
  })
})
