import { describe, it, expect, vi, beforeEach } from 'vitest'

const getAdminPlan = vi.hoisted(() => vi.fn())
vi.mock('../app/billing.server.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getAdminPlan,
}))

const { activePlanRow, mcpPlanActive } = await import('../app/mcpPlan.server.js')

const NOW = new Date('2026-12-22T12:00:00Z')
const db = (row) => ({ shopSubscription: { findUnique: async () => row } })
const ADMIN = { graphql: vi.fn() }

beforeEach(() => getAdminPlan.mockReset())

describe('activePlanRow', () => {
  it('is ACTIVE only, not grace, not a finished half-price month', () => {
    expect(activePlanRow({ status: 'ACTIVE' }, NOW)).toBe(true)
    expect(activePlanRow(null, NOW)).toBe(false)
    expect(activePlanRow({ status: 'CANCELLED', graceEndsAt: new Date('2026-12-25') }, NOW)).toBe(false)
    expect(activePlanRow({ status: 'ACTIVE', onIntroPlan: true, introEndsAt: new Date('2026-12-30') }, NOW)).toBe(true)
    expect(activePlanRow({ status: 'ACTIVE', onIntroPlan: true, introEndsAt: new Date('2026-12-01') }, NOW)).toBe(false)
  })
})

describe('mcpPlanActive', () => {
  it('lets a comped store in without a subscription', async () => {
    // FREE_ACCESS_SHOPS defaults to the Gripz store when the env is unset.
    expect(await mcpPlanActive({ db: db(null), shop: process.env.FREE_ACCESS_SHOPS?.split(',')[0] || 'xmcjg8-uh.myshopify.com', now: NOW })).toBe(true)
    expect(getAdminPlan).not.toHaveBeenCalled()
  })

  it('answers from the cached row without asking Shopify', async () => {
    expect(await mcpPlanActive({ db: db({ status: 'ACTIVE' }), shop: 'a.myshopify.com', admin: ADMIN, now: NOW })).toBe(true)
    expect(getAdminPlan).not.toHaveBeenCalled()
  })

  it('asks Shopify before refusing, so a missed webhook never locks out a paying store', async () => {
    getAdminPlan.mockResolvedValueOnce({ planName: 'Growth', paid: true })
    expect(await mcpPlanActive({ db: db({ status: 'CANCELLED' }), shop: 'a.myshopify.com', admin: ADMIN, now: NOW })).toBe(true)
    getAdminPlan.mockResolvedValueOnce({ planName: 'Preview', paid: false })
    expect(await mcpPlanActive({ db: db(null), shop: 'a.myshopify.com', admin: ADMIN, now: NOW })).toBe(false)
  })

  it('fails closed when nothing can confirm a plan', async () => {
    expect(await mcpPlanActive({ db: db(null), shop: 'a.myshopify.com', now: NOW })).toBe(false)
    getAdminPlan.mockRejectedValueOnce(new Error('shopify down'))
    const broken = { shopSubscription: { findUnique: async () => { throw new Error('db down') } } }
    expect(await mcpPlanActive({ db: broken, shop: 'a.myshopify.com', admin: ADMIN, now: NOW })).toBe(false)
  })
})
