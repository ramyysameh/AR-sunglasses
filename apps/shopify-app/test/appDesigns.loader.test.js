import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => {
  process.env.ENGRAVE_SHOPS = 'luly.myshopify.com'
  process.env.SHOPIFY_APP_URL = 'https://ar-sunglasses-tryon.vercel.app/'
  return { shop: 'luly.myshopify.com', db: null, deleted: [] }
})

vi.mock('../app/shopify.server.js', () => ({
  authenticate: {
    admin: async () => ({
      session: { shop: state.shop },
      admin: {
        graphql: async () => ({
          json: async () => ({ data: { nodes: [{ id: 'gid://shopify/Product/1', title: 'Medallion' }] } }),
        }),
      },
    }),
  },
}))
vi.mock('../app/db.server.js', () => ({
  get default() {
    return state.db
  },
}))
vi.mock('../app/storage.server.js', () => ({
  presignGet: async (key) => `https://s3.example/${key}?sig=1`,
  putObject: async () => {},
  getObjectBytes: async () => null,
  deletePrefix: async (prefix) => {
    state.deleted.push(prefix)
    return 1
  },
  MAX_PHOTO_BYTES: 10 * 1024 * 1024,
}))

const { createFakePrisma } = await import('./helpers/fakePrisma.js')
const { loader, action } = await import('../app/routes/app.designs.jsx')

const LULY = 'luly.myshopify.com'
const OTHER = 'other.myshopify.com'
let n = 0
const seed = (fields) =>
  state.db.engraveDesign.create({
    data: {
      shop: LULY,
      productId: 'gid://shopify/Product/1',
      front: { kind: 'text', text: 'Ahmed', style: 'latin' },
      back: { kind: 'blank' },
      token: `${String(++n).padStart(32, '0')}`,
      code: `LU-${String(n).padStart(5, 'A')}`,
      ...fields,
    },
  })

const req = (path = '/app/designs', init) => new Request(`https://ar-sunglasses-tryon.vercel.app${path}`, init)
const post = (fields) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return req('/app/designs', { method: 'POST', body })
}

beforeEach(() => {
  state.db = createFakePrisma()
  state.shop = LULY
  state.deleted = []
})

describe('app.designs loader', () => {
  it('sends a shop without custom engraving back to /app', async () => {
    state.shop = OTHER
    const res = await loader({ request: req() })
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('/app')
  })

  it("lists only this shop's designs that reached a cart, with thumbnails and workshop links", async () => {
    const inCart = await seed({ status: 'in_cart', inCartAt: new Date() })
    const done = await seed({ status: 'done', inCartAt: new Date() })
    await seed({ status: 'preview' })
    await seed({ status: 'in_cart', shop: OTHER })

    const data = await loader({ request: req() })
    const ids = data.designs.map((d) => d.id).sort()
    expect(ids).toEqual([inCart.id, done.id].sort())
    const row = data.designs.find((d) => d.id === inCart.id)
    expect(row).toMatchObject({
      code: inCart.code,
      status: 'in_cart',
      keep: false,
      productTitle: 'Medallion',
      downloadUrl: `https://ar-sunglasses-tryon.vercel.app/d/${inCart.token}`,
    })
    expect(row.thumbnailUrl).toContain(`engrave/${LULY}/${inCart.id}/preview-front.jpg`)
    expect(row).not.toHaveProperty('token')
  })

  it('searches by code', async () => {
    const a = await seed({ status: 'in_cart', code: 'LU-ABCDE' })
    await seed({ status: 'in_cart', code: 'LU-XYZWV' })
    const data = await loader({ request: req('/app/designs?q=abc') })
    expect(data.designs.map((d) => d.id)).toEqual([a.id])
    expect(data.q).toBe('abc')
  })
})

describe('app.designs action', () => {
  it('sends a shop without custom engraving back to /app', async () => {
    const d = await seed({ status: 'in_cart' })
    state.shop = OTHER
    const res = await action({ request: post({ intent: 'delete', id: d.id }) })
    expect(res.status).toBe(302)
    expect(state.db.engraveDesign.rows).toHaveLength(1)
  })

  it('marks done, keeps, and deletes (files first) only within the shop', async () => {
    const mine = await seed({ status: 'in_cart' })
    const theirs = await seed({ status: 'in_cart', shop: OTHER })

    expect(await action({ request: post({ intent: 'mark-done', id: mine.id }) })).toMatchObject({ ok: true })
    expect(await action({ request: post({ intent: 'keep', id: mine.id, keep: 'true' }) })).toMatchObject({ ok: true })
    expect(state.db.engraveDesign.rows.find((r) => r.id === mine.id)).toMatchObject({ status: 'done', keep: true })

    expect(await action({ request: post({ intent: 'delete', id: theirs.id }) })).toMatchObject({ ok: false })
    expect(state.deleted).toEqual([])
    expect(await action({ request: post({ intent: 'delete', id: mine.id }) })).toMatchObject({ ok: true })
    expect(state.deleted).toEqual([`engrave/${LULY}/${mine.id}/`])
    expect(state.db.engraveDesign.rows.map((r) => r.id)).toEqual([theirs.id])
  })

  it('refuses an unknown intent', async () => {
    const d = await seed({ status: 'in_cart' })
    expect(await action({ request: post({ intent: 'explode', id: d.id }) })).toMatchObject({ ok: false })
  })
})
