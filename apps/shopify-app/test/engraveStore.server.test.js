import { describe, it, expect, vi } from 'vitest'
import { createFakePrisma } from './helpers/fakePrisma.js'
import {
  newDesignIds,
  saveDesign,
  getDesignByToken,
  markInCart,
  setDesignFlags,
  listDesigns,
  cleanupDesigns,
  deleteDesign,
  purgeShopEngraving,
} from '../app/engraveStore.server.js'

const SHOP = 'a.myshopify.com'
const DAY = 86_400_000
const now = new Date('2026-12-23T12:00:00Z')
const ago = (days) => new Date(now.getTime() - days * DAY)

function seed(db, fields) {
  return db.engraveDesign.create({
    data: { shop: SHOP, productId: 'p1', front: {}, back: {}, token: `t${Math.random()}`, code: `c${Math.random()}`, ...fields },
  })
}

describe('newDesignIds', () => {
  it('makes well-formed, unique codes and tokens', () => {
    const codes = new Set()
    const tokens = new Set()
    for (let i = 0; i < 1000; i++) {
      const { token, code } = newDesignIds()
      expect(code).toMatch(/^LU-[2-9A-HJ-NP-Z]{5}$/)
      expect(token).toMatch(/^[0-9a-f]{32}$/)
      codes.add(code)
      tokens.add(token)
    }
    expect(codes.size).toBe(1000)
    expect(tokens.size).toBe(1000)
  })
})

describe('saveDesign', () => {
  it('stores files under engrave/<shop>/<id>/ and returns id, token, code', async () => {
    const db = createFakePrisma()
    const putObject = vi.fn(async () => {})
    const out = await saveDesign(db, {
      shop: SHOP, productId: 'p1', front: { text: 'hi' }, back: { text: 'yo' },
      files: { 'front.svg': { bytes: Buffer.from('<svg/>'), contentType: 'image/svg+xml' } },
      putObject,
    })
    expect(putObject).toHaveBeenCalledWith(`engrave/${SHOP}/${out.id}/front.svg`, expect.any(Buffer), 'image/svg+xml')
    expect(out.code).toMatch(/^LU-/)
    expect((await getDesignByToken(db, out.token)).id).toBe(out.id)
    expect(await getDesignByToken(db, 'nope')).toBeNull()
  })
  it('records the server-picked variant on the design', async () => {
    const db = createFakePrisma()
    const out = await saveDesign(db, {
      shop: SHOP, productId: 'p1', variantId: 'gid://shopify/ProductVariant/7', front: {}, back: {}, files: {}, putObject: async () => {},
    })
    expect((await getDesignByToken(db, out.token)).variantId).toBe('gid://shopify/ProductVariant/7')
  })
  it('retries on a unique-constraint collision', async () => {
    const db = createFakePrisma()
    const real = db.engraveDesign.create
    let calls = 0
    db.engraveDesign.create = async (args) => {
      if (calls++ < 2) throw Object.assign(new Error('unique'), { code: 'P2002' })
      return real(args)
    }
    const out = await saveDesign(db, { shop: SHOP, productId: 'p', front: {}, back: {}, files: {}, putObject: async () => {} })
    expect(calls).toBe(3)
    expect(out.id).toBeTruthy()
  })
  it('removes the row when an upload fails', async () => {
    const db = createFakePrisma()
    const deleteObjects = vi.fn(async () => {})
    await expect(
      saveDesign(db, { shop: SHOP, productId: 'p', front: {}, back: {}, files: { a: { bytes: Buffer.alloc(1), contentType: 'x' } }, putObject: async () => { throw new Error('s3 down') }, deleteObjects }),
    ).rejects.toThrow('s3 down')
    expect(db.engraveDesign.rows).toHaveLength(0)
  })

  it('deletes the files already uploaded (the shopper photo first) before the row when a later upload fails', async () => {
    const db = createFakePrisma()
    const order = []
    const put = vi.fn(async (key) => {
      if (key.endsWith('front.svg')) throw new Error('s3 down')
      order.push(`put ${key}`)
    })
    const deleteObjects = vi.fn(async (prefix) => {
      order.push(`delete ${prefix} rows=${db.engraveDesign.rows.length}`)
    })
    const files = {
      'front.orig': { bytes: Buffer.from('photo'), contentType: 'image/jpeg' },
      'front.svg': { bytes: Buffer.from('<svg/>'), contentType: 'image/svg+xml' },
    }
    await expect(saveDesign(db, { shop: SHOP, productId: 'p', front: {}, back: {}, files, putObject: put, deleteObjects })).rejects.toThrow('s3 down')
    expect(order).toHaveLength(2)
    expect(order[0]).toMatch(/^put engrave\/a\.myshopify\.com\/[^/]+\/front\.orig$/)
    const id = order[0].split('/')[2]
    // the whole design prefix goes, while the row still exists, then the row
    expect(order[1]).toBe(`delete engrave/${SHOP}/${id}/ rows=1`)
    expect(db.engraveDesign.rows).toHaveLength(0)
  })

  it('keeps the upload error (not a cleanup error) and still removes the row', async () => {
    const db = createFakePrisma()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(
      saveDesign(db, {
        shop: SHOP, productId: 'p', front: {}, back: {},
        files: { a: { bytes: Buffer.alloc(1), contentType: 'x' } },
        putObject: async () => { throw new Error('s3 down') },
        deleteObjects: async () => { throw new Error('delete failed too') },
      }),
    ).rejects.toThrow('s3 down')
    expect(db.engraveDesign.rows).toHaveLength(0)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('delete failed too'))
    log.mockRestore()
  })
})

describe('markInCart / flags / list', () => {
  it('markInCart with the wrong token returns false and changes nothing', async () => {
    const db = createFakePrisma()
    const row = await seed(db, { token: 'right' })
    expect(await markInCart(db, { shop: SHOP, id: row.id, token: 'wrong', variantId: 'gid://shopify/ProductVariant/2', now })).toBe(false)
    expect(db.engraveDesign.rows[0].status).toBe('preview')
    expect(await markInCart(db, { shop: SHOP, id: row.id, token: 'right', variantId: 'gid://shopify/ProductVariant/2', now })).toBe(true)
    expect(db.engraveDesign.rows[0]).toMatchObject({ status: 'in_cart', inCartAt: now, variantId: 'gid://shopify/ProductVariant/2' })
  })
  it('setDesignFlags and listDesigns are shop-scoped', async () => {
    const db = createFakePrisma()
    const a = await seed(db, { status: 'in_cart', code: 'LU-AAAAA' })
    await seed(db, { status: 'in_cart', shop: 'b.myshopify.com' })
    await seed(db, { status: 'preview' })
    expect(await setDesignFlags(db, { shop: 'b.myshopify.com', id: a.id, keep: true })).toBe(false)
    expect(await setDesignFlags(db, { shop: SHOP, id: a.id, keep: true, status: 'done' })).toBe(true)
    const list = await listDesigns(db, { shop: SHOP })
    expect(list.map((d) => d.id)).toEqual([a.id])
    expect(await listDesigns(db, { shop: SHOP, q: 'aaaa' })).toHaveLength(1)
    expect(await listDesigns(db, { shop: SHOP, q: 'zzzz' })).toHaveLength(0)
  })
})

describe('setDesignFlags status rules', () => {
  it('refuses a status outside preview | in_cart | done', async () => {
    const db = createFakePrisma()
    const a = await seed(db, { status: 'in_cart' })
    await expect(setDesignFlags(db, { shop: SHOP, id: a.id, status: 'shipped' })).rejects.toMatchObject({ code: 'BAD_STATUS' })
    expect(db.engraveDesign.rows[0].status).toBe('in_cart')
  })

  it('setting in_cart on a design with no inCartAt stamps it now; an existing date is kept', async () => {
    const db = createFakePrisma()
    const a = await seed(db, { status: 'preview' })
    const b = await seed(db, { status: 'done', inCartAt: ago(10) })
    expect(await setDesignFlags(db, { shop: SHOP, id: a.id, status: 'in_cart', now })).toBe(true)
    expect(await setDesignFlags(db, { shop: SHOP, id: b.id, status: 'in_cart', now })).toBe(true)
    expect(db.engraveDesign.rows.find((r) => r.id === a.id).inCartAt).toEqual(now)
    expect(db.engraveDesign.rows.find((r) => r.id === b.id).inCartAt).toEqual(ago(10))
  })
})

describe('deleteDesign', () => {
  it("deletes the design's files before its row, only within the shop", async () => {
    const db = createFakePrisma()
    const a = await seed(db, { status: 'in_cart' })
    const order = []
    const deleteObjects = vi.fn(async (prefix) => {
      order.push(`files ${prefix} rows=${db.engraveDesign.rows.length}`)
    })
    expect(await deleteDesign(db, { shop: 'b.myshopify.com', id: a.id, deleteObjects })).toBe(false)
    expect(deleteObjects).not.toHaveBeenCalled()
    expect(await deleteDesign(db, { shop: SHOP, id: a.id, deleteObjects })).toBe(true)
    expect(order).toEqual([`files engrave/${SHOP}/${a.id}/ rows=1`])
    expect(db.engraveDesign.rows).toHaveLength(0)
  })

  it('keeps the row when the files cannot be deleted', async () => {
    const db = createFakePrisma()
    const a = await seed(db, { status: 'done' })
    const deleteObjects = vi.fn(async () => {
      throw new Error('s3 down')
    })
    await expect(deleteDesign(db, { shop: SHOP, id: a.id, deleteObjects })).rejects.toThrow('s3 down')
    expect(db.engraveDesign.rows).toHaveLength(1)
  })

  it('refuses an empty shop', async () => {
    await expect(deleteDesign(createFakePrisma(), { shop: '', id: 'x', deleteObjects: vi.fn() })).rejects.toThrow(TypeError)
  })
})

describe('cleanupDesigns', () => {
  it('applies the retention rules and deletes objects before the row', async () => {
    const db = createFakePrisma()
    const p31 = await seed(db, { status: 'preview', createdAt: ago(31) })
    const p29 = await seed(db, { status: 'preview', createdAt: ago(29) })
    const c181 = await seed(db, { status: 'in_cart', createdAt: ago(200), inCartAt: ago(181) })
    const c179 = await seed(db, { status: 'in_cart', createdAt: ago(200), inCartAt: ago(179) })
    const d181 = await seed(db, { status: 'done', createdAt: ago(200), inCartAt: ago(181) })
    const kept = await seed(db, { status: 'preview', keep: true, createdAt: ago(400) })
    const seenAtDelete = []
    const deleteObjects = vi.fn(async (prefix) => {
      seenAtDelete.push([prefix, db.engraveDesign.rows.some((r) => prefix === `engrave/${SHOP}/${r.id}/`)])
    })
    const out = await cleanupDesigns(db, { now, deleteObjects })
    expect(out).toEqual({ deleted: 3, failed: 0 })
    expect(deleteObjects).toHaveBeenCalledWith(`engrave/${SHOP}/${p31.id}/`)
    expect(seenAtDelete.every(([, rowStillThere]) => rowStillThere)).toBe(true)
    expect(db.engraveDesign.rows.map((r) => r.id).sort()).toEqual([p29.id, c179.id, kept.id].sort())
    expect([c181.id, d181.id]).not.toEqual(expect.arrayContaining(db.engraveDesign.rows.map((r) => r.id)))
  })
  it('keeps a failing design, logs it, and still cleans the others', async () => {
    const db = createFakePrisma()
    const bad = await seed(db, { status: 'preview', createdAt: ago(41) })
    const good = await seed(db, { status: 'preview', createdAt: ago(40) })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const deleteObjects = async (prefix) => {
      if (prefix.includes(bad.id)) throw new Error('boom')
    }
    const out = await cleanupDesigns(db, { now, deleteObjects })
    expect(out).toEqual({ deleted: 1, failed: 1 })
    expect(db.engraveDesign.rows.map((r) => r.id)).toEqual([bad.id])
    expect(log).toHaveBeenCalledWith(expect.stringContaining(bad.id))
    expect(good.id).not.toBe(bad.id)
    log.mockRestore()
  })
})

describe('purgeShopEngraving', () => {
  it("deletes everything under engrave/<shop>/ once, before the shop's design and template rows, leaving other shops", async () => {
    const db = createFakePrisma()
    await seed(db, {})
    await seed(db, {})
    await seed(db, { shop: 'b.myshopify.com' })
    const piece = { shape: 'circle', outerWmm: 30, outerHmm: 30, areaWmm: 26, areaHmm: 26 }
    for (const [shop, productId] of [[SHOP, 'gid://shopify/Product/1'], [SHOP, 'gid://shopify/Product/2'], ['b.myshopify.com', 'gid://shopify/Product/3']]) {
      await db.engraveTemplate.upsert({ where: { shop_productId: { shop, productId } }, create: { shop, productId, ...piece }, update: {} })
    }
    const order = []
    const deleteObjects = vi.fn(async (prefix) => {
      order.push(`files ${prefix} designs=${db.engraveDesign.rows.length} templates=${db.engraveTemplate.rows.length}`)
    })
    // also covers files no row points at (a half-saved design, a stray template photo)
    expect(await purgeShopEngraving(db, SHOP, deleteObjects)).toEqual({ designs: 2, templates: 2 })
    expect(order).toEqual([`files engrave/${SHOP}/ designs=3 templates=3`])
    expect(db.engraveDesign.rows.map((r) => r.shop)).toEqual(['b.myshopify.com'])
    expect(db.engraveTemplate.rows.map((r) => r.shop)).toEqual(['b.myshopify.com'])
  })

  it('keeps every row when the files cannot be deleted', async () => {
    const db = createFakePrisma()
    await seed(db, {})
    await db.engraveTemplate.upsert({
      where: { shop_productId: { shop: SHOP, productId: 'p' } },
      create: { shop: SHOP, productId: 'p', shape: 'bar', outerWmm: 1, outerHmm: 1, areaWmm: 1, areaHmm: 1 },
      update: {},
    })
    await expect(purgeShopEngraving(db, SHOP, async () => { throw new Error('s3 down') })).rejects.toThrow('s3 down')
    expect(db.engraveDesign.rows).toHaveLength(1)
    expect(db.engraveTemplate.rows).toHaveLength(1)
  })

  it('refuses an empty or path-like shop before touching storage or rows', async () => {
    const db = createFakePrisma()
    await seed(db, {})
    const deleteObjects = vi.fn()
    const designs = vi.spyOn(db.engraveDesign, 'deleteMany')
    const templates = vi.spyOn(db.engraveTemplate, 'deleteMany')
    for (const bad of [undefined, '', null, 42, '../x', 'a.myshopify.com/../b']) {
      await expect(purgeShopEngraving(db, bad, deleteObjects)).rejects.toThrow(TypeError)
    }
    expect(deleteObjects).not.toHaveBeenCalled()
    expect(designs).not.toHaveBeenCalled()
    expect(templates).not.toHaveBeenCalled()
    expect(db.engraveDesign.rows).toHaveLength(1)
  })
})
