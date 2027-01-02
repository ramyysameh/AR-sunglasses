// The frame width a merchant types on a model's card: saved by the Models
// action and served to the try-on window. Runs on a fake database.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const SHOP = 'frames.myshopify.com'
const state = vi.hoisted(() => ({ rows: [] }))
const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value)

vi.mock('../app/shopify.server.js', () => ({
  authenticate: { admin: async () => ({ session: { shop: 'frames.myshopify.com' }, admin: {} }) },
}))
vi.mock('../app/storage.server.js', () => ({ deleteModelGlb: vi.fn() }))
vi.mock('../app/db.server.js', () => ({
  default: {
    modelAsset: {
      updateMany: async ({ where, data }) => {
        const hit = state.rows.filter((row) => matches(row, where))
        hit.forEach((row) => Object.assign(row, data))
        return { count: hit.length }
      },
      findFirst: async ({ where }) => state.rows.find((row) => matches(row, where)) ?? null,
    },
    productMapping: { findUnique: async () => ({ modelAsset: state.rows[0] }) },
    session: { findFirst: async () => ({ id: 's' }) },
  },
}))

const prisma = (await import('../app/db.server.js')).default
const { action } = await import('../app/routes/app.models.jsx')
const { getTryonConfig } = await import('../app/tryonConfig.server.js')
const { registerModelByUrl } = await import('../app/models.server.js')

const save = (frameWidthMm, modelAssetId = 'mine') => action({
  request: new Request('https://x/app/models', {
    method: 'POST',
    body: new URLSearchParams({ intent: 'set-frame-width', modelAssetId, frameWidthMm }),
  }),
})

beforeEach(() => {
  state.rows = [
    { id: 'mine', shop: SHOP, sourceUrl: 'https://cdn.shopify.com/s/files/1/a.glb', fitMetadata: {}, sizeMultiplier: 1.2, frameWidthMm: null },
    { id: 'theirs', shop: 'other.myshopify.com', fitMetadata: {}, sizeMultiplier: 1, frameWidthMm: null },
  ]
})

describe('saving a frame width', () => {
  it('stores it without touching the slider', async () => {
    expect(await save('130')).toEqual({ frameWidthSaved: true, frameWidthMm: 130 })
    expect(state.rows[0]).toMatchObject({ frameWidthMm: 130, sizeMultiplier: 1.2 })
  })

  it('goes back to the automatic fit when the box is emptied', async () => {
    await save('130')
    expect(await save('')).toEqual({ frameWidthSaved: true, frameWidthMm: null })
    expect(state.rows[0].frameWidthMm).toBeNull()
  })

  it('refuses a width no frame has and keeps the old one', async () => {
    await save('130')
    expect((await save('52')).error).toMatch(/between 100 and 180 mm.*not the lens size/)
    expect(state.rows[0].frameWidthMm).toBe(130)
  })

  it('refuses a model from another shop', async () => {
    expect(await save('130', 'theirs')).toEqual({ error: 'That model no longer exists.' })
    expect(state.rows[1].frameWidthMm).toBeNull()
  })
})

describe('serving a frame width to the try-on window', () => {
  // The real-size test mode needs the width itself; everyone else must be served
  // exactly what they were before the width existed.
  it('sends the width itself only when one is typed', async () => {
    expect(await getTryonConfig(prisma, SHOP, 'p')).toEqual({ modelUrl: '/models/mine.glb', fitMetadata: {}, sizeMultiplier: 1.2 })
    await save('130')
    expect((await getTryonConfig(prisma, SHOP, 'p')).frameWidthMm).toBe(130)
    expect((await registerModelByUrl(prisma, state.rows[0].sourceUrl, SHOP)).frameWidthMm).toBe(130)
  })

  it('puts it into the size of a mapped product', async () => {
    expect((await getTryonConfig(prisma, SHOP, 'p')).sizeMultiplier).toBe(1.2)
    await save('130')
    expect((await getTryonConfig(prisma, SHOP, 'p')).sizeMultiplier).toBeCloseTo(1.2 * 130 / 145, 6)
  })

  it('puts it into the size of a model set by its file address', async () => {
    await save('130')
    const served = await registerModelByUrl(prisma, state.rows[0].sourceUrl, SHOP)
    expect(served.sizeMultiplier).toBeCloseTo(1.2 * 130 / 145, 6)
  })
})
