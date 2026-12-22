import { describe, expect, it, vi } from 'vitest'
import {
  getAgentListing,
  isOptedOut,
  handleAgentListingAction,
  setAgentListing,
} from '../app/agentListing.server.js'

const SHOP = 'demo.myshopify.com'
const makeDb = (row) => ({
  shopSetting: {
    findUnique: vi.fn(async () => row),
    upsert: vi.fn(async ({ create }) => create),
  },
  tryonCatalogItem: { deleteMany: vi.fn(async () => ({ count: 3 })) },
  $transaction: vi.fn(async (ops) => Promise.all(ops)),
})

describe('agent listing setting', () => {
  it('treats a missing row as listed', async () => {
    expect(await getAgentListing(makeDb(null), SHOP)).toBe(true)
  })

  it('reads a stored opt-out', async () => {
    expect(await getAgentListing(makeDb({ listedInAgentSearch: false }), SHOP)).toBe(false)
  })

  it('returns null, not listed, when the read fails', async () => {
    const db = { shopSetting: { findUnique: async () => { throw new Error('down') } } }
    expect(await getAgentListing(db, SHOP)).toBeNull()
  })

  it('isOptedOut is true only for an explicit opt-out and throws on read errors', async () => {
    expect(await isOptedOut(makeDb(null), SHOP)).toBe(false)
    expect(await isOptedOut(makeDb({ listedInAgentSearch: true }), SHOP)).toBe(false)
    expect(await isOptedOut(makeDb({ listedInAgentSearch: false }), SHOP)).toBe(true)
    const db = { shopSetting: { findUnique: async () => { throw new Error('down') } } }
    await expect(isOptedOut(db, SHOP)).rejects.toThrow('down')
  })

  it('opting out deletes the shop catalog rows in the same transaction', async () => {
    const db = makeDb(null)
    await setAgentListing(db, SHOP, false)
    expect(db.$transaction).toHaveBeenCalledTimes(1)
    expect(db.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({ where: { shop: SHOP } })
  })

  it('opting back in only saves the setting', async () => {
    const db = makeDb(null)
    await setAgentListing(db, SHOP, true)
    expect(db.tryonCatalogItem.deleteMany).not.toHaveBeenCalled()
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('does not report saved when the catalog delete fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = makeDb(null)
    db.$transaction = vi.fn(async () => { throw new Error('delete failed') })
    const form = new FormData()
    form.set('listed', 'false')
    const result = await handleAgentListingAction({ form, db, shop: SHOP })
    expect(result.ok).toBe(false)
    expect(result.listedInAgentSearch).toBeUndefined()
    spy.mockRestore()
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
