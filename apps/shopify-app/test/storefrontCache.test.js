import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const vercel = vi.hoisted(() => ({
  dangerouslyDeleteByTag: vi.fn(async () => {}),
  cache: { get: vi.fn(async () => null), set: vi.fn(async () => {}), delete: vi.fn(async () => {}) },
}))
vi.mock('@vercel/functions', () => ({
  dangerouslyDeleteByTag: vercel.dangerouslyDeleteByTag,
  getCache: () => vercel.cache,
}))

const { applySubscriptionUpdate } = await import('../app/billing.server.js')
const { setGoogleEvents } = await import('../app/analyticsSettings.server.js')
const { mapProductToModel } = await import('../app/models.server.js')
const { wasBlockSeen, rememberBlockSeen } = await import('../app/storefrontCache.server.js')

const SHOP = 'store.myshopify.com'
const TAG = `tryon-available:${SHOP}`
const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

/** The write must be done before the answer is cleared, or the old one is cached again. */
function recorder() {
  const order = []
  const write = (result) => vi.fn(async () => { order.push('write'); return result })
  vercel.dangerouslyDeleteByTag.mockImplementation(async (tag) => { order.push(tag) })
  vercel.cache.delete.mockImplementation(async (key) => { order.push(key) })
  return { order, write }
}

beforeEach(() => vi.clearAllMocks())

describe('clearing the remembered storefront answers', () => {
  it.each(['ACTIVE', 'CANCELLED'])('clears the plan answer after a plan turns %s', async (status) => {
    const { order, write } = recorder()
    const db = { shopSubscription: { findUnique: async () => null, upsert: write({ status }) } }
    expect(await applySubscriptionUpdate(db, SHOP, { name: 'Growth', status }, new Date())).toEqual({ status })
    expect(order).toEqual(['write', TAG])
  })

  it('clears it after an analytics setting changes', async () => {
    const { order, write } = recorder()
    await setGoogleEvents({ shopSetting: { upsert: write({}) } }, SHOP, true)
    expect(order).toEqual(['write', TAG])
  })

  it('forgets the installed mark after a product is mapped', async () => {
    const { order, write } = recorder()
    const db = { modelAsset: { findFirst: async () => ({ id: 'a' }) }, productMapping: { upsert: write({ id: 'm' }) } }
    expect(await mapProductToModel(db, SHOP, 'gid://shopify/Product/1', 'a')).toEqual({ id: 'm' })
    expect(order).toEqual(['write', `block-seen:${SHOP}`])
  })

  it('never fails a plan change because the cache is down', async () => {
    vercel.dangerouslyDeleteByTag.mockRejectedValue(new Error('cache down'))
    const db = { shopSubscription: { findUnique: async () => null, upsert: async () => ({ status: 'ACTIVE' }) } }
    await expect(applySubscriptionUpdate(db, SHOP, { name: 'Pro', status: 'ACTIVE' }, new Date())).resolves.toEqual({ status: 'ACTIVE' })
  })

  it('falls back to the database when the cache cannot be read or written', async () => {
    vercel.cache.get.mockRejectedValueOnce(new Error('cache down'))
    vercel.cache.set.mockRejectedValueOnce(new Error('cache down'))
    expect(await wasBlockSeen(SHOP)).toBe(false)
    await expect(rememberBlockSeen(SHOP)).resolves.toBeUndefined()
  })
})

describe('robots.txt', () => {
  const rule = /^Disallow: (.+)$/m.exec(read('../public/robots.txt'))[1].trim()
  // robots.txt matching: a prefix of path + query, where * is any run of characters.
  const blocked = (url) => new RegExp(`^${rule.split('*').map((part) => part.replace(/[.?+^$()[\]{}|\\]/g, '\\$&')).join('.*')}`).test(url)

  it('blocks the button link as the theme block writes it, and only that one', () => {
    const query = /href="\{\{ tryon_page_url \}\}(\?utm_source=store)/.exec(read('../extensions/tryon-button/snippets/tryon_core.liquid'))[1]
    expect(blocked(`/try/store/round-frame${query}`)).toBe(true)
    expect(blocked(`/try/store/round-frame${query}&size=1.2`)).toBe(true)
    for (const open of ['/try/store/round-frame', '/try/store/round-frame?size=1.2', '/try/store/round-frame?utm_source=chatgpt', '/', '/mcp']) {
      expect(blocked(open)).toBe(false)
    }
  })
})
