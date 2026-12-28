import { describe, it, expect, vi, beforeEach } from 'vitest'

let subscription = null
let lookupFails = false
let settingsFail = false

vi.mock('../app/db.server.js', () => ({
  default: {
    shopSubscription: {
      findUnique: async () => {
        if (lookupFails) throw new Error('Timed out fetching a new connection from the connection pool.')
        return subscription
      },
    },
    shopSetting: {
      findUnique: async () => {
        if (settingsFail) throw new Error('db down')
        return { analyticsSince: new Date(), googleEvents: false, shopGid: null }
      },
    },
  },
}))

const { loader } = await import('../app/routes/api.tryon-available.jsx')

const ask = (shop) => loader({
  request: new Request(`https://app.test/api/tryon-available${shop === undefined ? '' : `?shop=${encodeURIComponent(shop)}`}`),
})

const DAY = 24 * 3600 * 1000

describe('GET /api/tryon-available', () => {
  beforeEach(() => {
    subscription = null
    lookupFails = false
    settingsFail = false
  })

  it('says no for a shop that never subscribed', async () => {
    const res = await ask('never-paid.myshopify.com')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ available: false })
  })

  it('says yes for an active subscription', async () => {
    subscription = { status: 'ACTIVE', graceEndsAt: null }
    expect(await (await ask('paying.myshopify.com')).json()).toEqual({ available: true, analytics: true })
  })

  it('keeps try-on during the grace period after a lapse', async () => {
    subscription = { status: 'CANCELLED', graceEndsAt: new Date(Date.now() + DAY) }
    expect(await (await ask('lapsing.myshopify.com')).json()).toEqual({ available: true, analytics: true })
  })

  it('says no once the grace period is over', async () => {
    subscription = { status: 'CANCELLED', graceEndsAt: new Date(Date.now() - DAY) }
    expect(await (await ask('lapsed.myshopify.com')).json()).toEqual({ available: false })
  })

  it('says yes for the owner-comped store without a subscription row', async () => {
    // FREE_ACCESS_SHOPS defaults to the Gripz store when the env var is unset.
    expect(await (await ask('xmcjg8-uh.myshopify.com')).json()).toEqual({ available: true, analytics: true })
  })

  it('is readable cross-origin and cached at the edge', async () => {
    const res = await ask('never-paid.myshopify.com')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cache-Control')).toContain('s-maxage=3600')
    expect(res.headers.get('Vercel-Cache-Tag')).toBe('tryon-available:never-paid.myshopify.com')
  })

  it.each([undefined, '', 'not a shop', 'evil.com'])('rejects a bad shop %j', async (shop) => {
    expect((await ask(shop)).status).toBe(400)
  })

  // The button script keeps its buttons on anything but a clear "no", so a
  // database blip must not be cached or reported as "not available".
  it('answers an uncached 503 when the database cannot be reached', async () => {
    lookupFails = true
    const res = await ask('paying.myshopify.com')
    expect(res.status).toBe(503)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  // Cached, it would switch the store's analytics off for an hour.
  it('keeps try-on but caches nothing when the settings cannot be read', async () => {
    subscription = { status: 'ACTIVE', graceEndsAt: null }
    settingsFail = true
    const res = await ask('paying.myshopify.com')
    expect(await res.json()).toEqual({ available: true })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Vercel-Cache-Tag')).toBeNull()
  })
})
