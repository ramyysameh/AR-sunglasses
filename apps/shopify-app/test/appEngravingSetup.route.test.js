import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => {
  process.env.ENGRAVE_SHOPS = 'luly.myshopify.com'
  return { shop: 'luly.myshopify.com', db: null }
})

vi.mock('../app/shopify.server.js', () => ({
  authenticate: {
    admin: async () => ({
      session: { shop: state.shop },
      admin: {
        graphql: async () => ({
          json: async () => ({
            data: { product: { id: 'gid://shopify/Product/101', title: 'Medallion', options: [{ name: 'Back', optionValues: [{ name: 'Engraved' }, { name: 'Blank' }] }] } },
          }),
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
  deletePrefix: async () => 0,
  MAX_PHOTO_BYTES: 10 * 1024 * 1024,
}))

const { createFakePrisma } = await import('./helpers/fakePrisma.js')
const { loader, action } = await import('../app/routes/app.engraving.$productId.jsx')

const req = (init) => new Request('https://ar-sunglasses-tryon.vercel.app/app/engraving/101', init)
const post = (fields) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return req({ method: 'POST', body })
}

beforeEach(() => {
  state.db = createFakePrisma()
  state.shop = 'luly.myshopify.com'
})

describe('app.engraving.$productId', () => {
  it('sends a shop without custom engraving back to /app (loader and action)', async () => {
    state.shop = 'other.myshopify.com'
    expect((await loader({ request: req(), params: { productId: '101' } })).headers.get('Location')).toBe('/app')
    const res = await action({ request: post({ intent: 'save-piece', shape: 'circle', outerWmm: '30', areaWmm: '26' }), params: { productId: '101' } })
    expect(res.status).toBe(302)
    expect(state.db.engraveTemplate.rows).toHaveLength(0)
  })

  it('refuses a product id that is not a number', async () => {
    expect((await loader({ request: req(), params: { productId: 'abc' } })).status).toBe(302)
  })

  it("loads the product's real options and an empty setup", async () => {
    const data = await loader({ request: req(), params: { productId: '101' } })
    expect(data).toMatchObject({
      notFound: false,
      hasTemplate: false,
      setup: 'none',
      enabled: false,
      product: { title: 'Medallion', options: [{ name: 'Back', values: ['Engraved', 'Blank'] }] },
      photos: { model: null, closeup: null },
    })
  })

  it('saves the piece through the action, then shows it', async () => {
    const out = await action({ request: post({ intent: 'save-piece', shape: 'circle', outerWmm: '30', areaWmm: '26' }), params: { productId: '101' } })
    expect(out).toMatchObject({ ok: true })
    const data = await loader({ request: req(), params: { productId: '101' } })
    expect(data).toMatchObject({ hasTemplate: true, setup: 'partial', piece: { shape: 'circle', outerWmm: 30, outerHmm: 30 } })
  })
})
