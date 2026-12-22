import { describe, expect, it, vi } from 'vitest'
import {
  getAgentListing,
  handleAgentListingAction,
  setAgentListing,
} from '../app/agentListing.server.js'

const SHOP = 'demo.myshopify.com'
const makeDb = (row) => ({
  shopSetting: {
    findUnique: vi.fn(async () => row),
    upsert: vi.fn(async ({ create }) => create),
  },
})

describe('agent listing setting', () => {
  it('treats a missing row as listed', async () => {
    expect(await getAgentListing(makeDb(null), SHOP)).toBe(true)
  })

  it('reads a stored opt-out', async () => {
    expect(await getAgentListing(makeDb({ listedInAgentSearch: false }), SHOP)).toBe(false)
  })

  it('treats a failed read as listed', async () => {
    const db = { shopSetting: { findUnique: async () => { throw new Error('down') } } }
    expect(await getAgentListing(db, SHOP)).toBe(true)
  })

  it('upserts the setting for the shop', async () => {
    const db = makeDb(null)
    await setAgentListing(db, SHOP, false)
    expect(db.shopSetting.upsert).toHaveBeenCalledWith({
      where: { shop: SHOP },
      create: { shop: SHOP, listedInAgentSearch: false },
      update: { listedInAgentSearch: false },
    })
  })

  it('action set-agent-listing with listed=false upserts false', async () => {
    const db = makeDb(null)
    const form = new FormData()
    form.set('intent', 'set-agent-listing')
    form.set('listed', 'false')
    const result = await handleAgentListingAction({ form, db, shop: SHOP })
    expect(db.shopSetting.upsert.mock.calls[0][0].create).toEqual({ shop: SHOP, listedInAgentSearch: false })
    expect(result).toMatchObject({ ok: true, listedInAgentSearch: false })
  })

  it('action with listed=true upserts true', async () => {
    const db = makeDb(null)
    const form = new FormData()
    form.set('listed', 'true')
    await handleAgentListingAction({ form, db, shop: SHOP })
    expect(db.shopSetting.upsert.mock.calls[0][0].create.listedInAgentSearch).toBe(true)
  })

  it('action rejects a missing or odd listed value without writing', async () => {
    const db = makeDb(null)
    const form = new FormData()
    form.set('listed', 'maybe')
    const result = await handleAgentListingAction({ form, db, shop: SHOP })
    expect(db.shopSetting.upsert).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
  })
})
