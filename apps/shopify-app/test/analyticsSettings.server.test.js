import { describe, it, expect, beforeEach, vi } from 'vitest'
vi.mock('../app/db.server.js', () => ({ default: {} }))

import { pixelState, setGoogleEvents, storefrontFlags, turnOff, turnOn } from '../app/analyticsSettings.server.js'
import { validPixelKey } from '../app/tryonAnalytics.server.js'

const SHOP = 'stats.myshopify.com'
let row
let db
const calls = []
const adminWith = (answers) => ({
  graphql: async (query, options) => {
    const name = query.match(/(?:query|mutation) (\w+)/)[1]
    calls.push({ name, variables: options?.variables })
    const answer = answers[name]
    if (answer instanceof Error) throw answer
    return Response.json(answer)
  },
})
const pixel = (id) => ({ data: { webPixel: id ? { id } : null } })
const denied = Object.assign(new Error('Access denied for webPixel field.'), { body: { errors: { graphQLErrors: [{ extensions: { code: 'ACCESS_DENIED' } }] } } })
// Shopify's real answer for a store that never had the pixel: an error, not null.
const NONE = 'No web pixel was found for this app.'
const noPixel = Object.assign(new Error(NONE), { body: { errors: { graphQLErrors: [{ message: NONE, path: ['webPixel'] }] } } })

beforeEach(() => {
  calls.length = 0
  row = null
  vi.stubEnv('SHOPIFY_API_SECRET', 'test-secret')
  db = { shopSetting: {
    findUnique: async () => row,
    upsert: async ({ create, update }) => { row = row ? { ...row, ...update } : { googleEvents: false, analyticsSince: null, ...create }; return row },
  } }
})

describe('turning analytics on', () => {
  const ok = { ShopId: { data: { shop: { id: 'gid://shopify/Shop/7' } } } }

  it('connects the pixel with this store key, then starts counting', async () => {
    const admin = adminWith({ ...ok, AppPixel: pixel(null), PixelCreate: { data: { webPixelCreate: { userErrors: [], webPixel: { id: 'p1' } } } } })
    await turnOn({ db, admin, shop: SHOP, now: new Date('2026-12-26T00:00:00Z') })
    const settings = JSON.parse(calls.find((call) => call.name === 'PixelCreate').variables.webPixel.settings)
    expect(settings.shop).toBe(SHOP)
    expect(validPixelKey(SHOP, settings.key)).toBe(true)
    expect(row).toMatchObject({ analyticsSince: new Date('2026-12-26T00:00:00Z'), shopGid: 'gid://shopify/Shop/7' })
  })

  it.each([
    ['thrown by the client', noPixel],
    ['in the answer body', { data: null, errors: [{ message: NONE }] }],
  ])('connects the first pixel when Shopify says there is none, %s', async (_, none) => {
    const admin = adminWith({ ...ok, AppPixel: none, PixelCreate: { data: { webPixelCreate: { userErrors: [], webPixel: { id: 'p1' } } } } })
    await turnOn({ db, admin, shop: SHOP })
    expect(calls.some((call) => call.name === 'PixelCreate')).toBe(true)
    expect(row.analyticsSince).toBeInstanceOf(Date)
  })

  it('refreshes an existing pixel and keeps the original start date', async () => {
    row = { analyticsSince: new Date('2026-12-01T00:00:00Z') }
    const admin = adminWith({ ...ok, AppPixel: pixel('p1'), PixelUpdate: { data: { webPixelUpdate: { userErrors: [], webPixel: { id: 'p1' } } } } })
    await turnOn({ db, admin, shop: SHOP })
    expect(calls.some((call) => call.name === 'PixelCreate')).toBe(false)
    expect(row.analyticsSince).toEqual(new Date('2026-12-01T00:00:00Z'))
  })

  it('starts counting afresh when the pixel had been removed', async () => {
    row = { analyticsSince: new Date('2026-12-01T00:00:00Z') }
    const admin = adminWith({ ...ok, AppPixel: pixel(null), PixelCreate: { data: { webPixelCreate: { userErrors: [], webPixel: { id: 'p2' } } } } })
    await turnOn({ db, admin, shop: SHOP, now: new Date('2026-12-26T00:00:00Z') })
    expect(row.analyticsSince).toEqual(new Date('2026-12-26T00:00:00Z'))
  })

  it('stays off when Shopify refuses, and says permission is missing when it is', async () => {
    const refused = adminWith({ ...ok, AppPixel: pixel(null), PixelCreate: { data: { webPixelCreate: { userErrors: [{ message: 'bad settings' }], webPixel: null } } } })
    await expect(turnOn({ db, admin: refused, shop: SHOP })).rejects.toThrow('bad settings')
    await expect(turnOn({ db, admin: adminWith({ ...ok, AppPixel: denied }), shop: SHOP })).rejects.toMatchObject({ code: 'NO_PERMISSION' })
    expect(row).toBe(null)
  })
})

describe('turning analytics off', () => {
  it('stops counting first, then removes the pixel', async () => {
    row = { analyticsSince: new Date() }
    await turnOff({ db, admin: adminWith({ AppPixel: pixel('p1'), PixelDelete: { data: { webPixelDelete: { userErrors: [], deletedWebPixelId: 'p1' } } } }), shop: SHOP })
    expect(row.analyticsSince).toBe(null)
    expect(calls.find((call) => call.name === 'PixelDelete').variables).toEqual({ id: 'p1' })
  })
  it('is off even when the pixel cannot be removed', async () => {
    row = { analyticsSince: new Date() }
    await turnOff({ db, admin: adminWith({ AppPixel: denied }), shop: SHOP })
    expect(row.analyticsSince).toBe(null)
  })
})

describe('reading the state', () => {
  it('tells connected, missing and unknown apart', async () => {
    expect(await pixelState(adminWith({ AppPixel: pixel('p1') }))).toBe('connected')
    expect(await pixelState(adminWith({ AppPixel: pixel(null) }))).toBe('missing')
    expect(await pixelState(adminWith({ AppPixel: denied }))).toBe('missing')
    expect(await pixelState(adminWith({ AppPixel: noPixel }))).toBe('missing')
    expect(await pixelState(adminWith({ AppPixel: new Error('socket hang up') }))).toBe('unknown')
  })
  it('reads an access-denied answer that arrives in the body', async () => {
    expect(await pixelState(adminWith({ AppPixel: { data: null, errors: [{ message: 'Access denied', extensions: { code: 'ACCESS_DENIED' } }] } }))).toBe('missing')
  })
  it('gives the storefront only what is switched on, and nothing on a database error', async () => {
    expect(await storefrontFlags(db, SHOP)).toEqual({})
    row = { analyticsSince: new Date(), googleEvents: false }
    expect(await storefrontFlags(db, SHOP)).toEqual({ analytics: true })
    await setGoogleEvents(db, SHOP, true)
    expect(await storefrontFlags(db, SHOP)).toEqual({ analytics: true, google: true })
    db.shopSetting.findUnique = async () => { throw new Error('db down') }
    expect(await storefrontFlags(db, SHOP)).toEqual({})
  })
})
