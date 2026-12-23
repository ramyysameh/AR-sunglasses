import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ cleanup: vi.fn() }))

vi.mock('../app/db.server.js', () => ({ default: { tag: 'db' } }))
vi.mock('../app/engraveStore.server.js', () => ({ cleanupDesigns: (...a) => h.cleanup(...a) }))

const route = await import('../app/routes/api.cron.engrave-cleanup.jsx')
const req = (auth) =>
  new Request('https://app.test/api/cron/engrave-cleanup', { headers: auth ? { authorization: auth } : {} })

beforeEach(() => {
  vi.clearAllMocks()
  h.cleanup.mockResolvedValue({ deleted: 3, failed: 1 })
  process.env.CRON_SECRET = 'sekret'
})
afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('engrave-cleanup cron route', () => {
  it('declares maxDuration 60', () => {
    expect(route.config).toEqual({ maxDuration: 60 })
  })

  it('returns 500 when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    expect((await route.loader({ request: req('Bearer x') })).status).toBe(500)
    expect(h.cleanup).not.toHaveBeenCalled()
  })

  it('returns 401 without the bearer', async () => {
    expect((await route.loader({ request: req() })).status).toBe(401)
    expect((await route.loader({ request: req('Bearer nope') })).status).toBe(401)
    expect((await route.loader({ request: req('sekret') })).status).toBe(401)
    expect(h.cleanup).not.toHaveBeenCalled()
  })

  it('calls cleanupDesigns once and returns { deleted, failed }', async () => {
    const res = await route.loader({ request: req('Bearer sekret') })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ deleted: 3, failed: 1 })
    expect(h.cleanup).toHaveBeenCalledTimes(1)
    expect(h.cleanup.mock.calls[0][0]).toEqual({ tag: 'db' })
  })
})
