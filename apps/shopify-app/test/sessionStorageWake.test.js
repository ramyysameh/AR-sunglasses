import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The production failure this guards (2026-12-28): Neon suspends the database
// when nobody uses it. A server that started while it was asleep failed the
// session library's one startup check, and the library kept that failure for
// the life of the server, so every admin page on it answered "Application
// Error" long after the database was awake again.
//
// shopify.server.js and the session library are the real ones here. Only the
// database is simulated.
const database = vi.hoisted(() => ({ asleep: true, checks: 0, session: {} }))
vi.mock('../app/db.server', () => ({ default: { session: database.session } }))

const ROW = {
  id: 'offline_shop.myshopify.com',
  shop: 'shop.myshopify.com',
  state: '',
  isOnline: false,
  scope: 'write_products',
  expires: null,
  accessToken: 'test-token',
}

const answer = (value) => async () => {
  if (database.asleep) throw new Error("Can't reach database server")
  return value
}

/** Start a server: a fresh copy of the module, as on a new instance. */
async function startServer() {
  vi.resetModules()
  return (await import('../app/shopify.server.js')).sessionStorage
}

/** Let every startup check and wait run out. */
const letTimePass = () => vi.advanceTimersByTimeAsync(120_000)

/** Follow a request to its end without tripping the unhandled-rejection guard. */
const settle = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  )

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('SHOPIFY_API_KEY', 'test-key')
  vi.stubEnv('SHOPIFY_API_SECRET', 'test-secret')
  vi.stubEnv('SHOPIFY_APP_URL', 'https://app.example.com')
  vi.stubEnv('SCOPES', 'write_products')
  vi.spyOn(console, 'log').mockImplementation(() => {})

  database.asleep = true
  database.checks = 0
  Object.assign(database.session, {
    count: vi.fn(async () => {
      database.checks += 1
      return answer(1)()
    }),
    findUnique: vi.fn(answer(ROW)),
    findMany: vi.fn(answer([ROW])),
    upsert: vi.fn(answer(ROW)),
    delete: vi.fn(answer(ROW)),
    deleteMany: vi.fn(answer({ count: 1 })),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('session storage on a server that started while the database slept', () => {
  it.each([
    ['loadSession', (storage) => storage.loadSession(ROW.id), 'findUnique'],
    ['findSessionsByShop', (storage) => storage.findSessionsByShop(ROW.shop), 'findMany'],
    ['storeSession', (storage) => storage.storeSession({ id: ROW.id, toObject: () => ({}) }), 'upsert'],
    ['deleteSession', (storage) => storage.deleteSession(ROW.id), 'delete'],
    ['deleteSessions', (storage) => storage.deleteSessions([ROW.id]), 'deleteMany'],
  ])('%s works again once the database is awake', async (_name, call, query) => {
    const storage = await startServer()
    await letTimePass()
    database.asleep = false

    const request = settle(call(storage))
    await letTimePass()

    expect((await request).error).toBeUndefined()
    expect(database.session[query]).toHaveBeenCalledTimes(1)
  })

  it('serves a request that arrives while the database is still waking up', async () => {
    const storage = await startServer()
    const request = settle(storage.loadSession(ROW.id))
    // Past the last of the two attempts, five seconds apart, that the library
    // makes by default. Neon itself wakes in under four seconds.
    await vi.advanceTimersByTimeAsync(7_000)
    database.asleep = false
    await letTimePass()

    expect((await request).value?.shop).toBe(ROW.shop)
  })

  it('still reports the failure while the database is down, then recovers', async () => {
    const storage = await startServer()
    const during = settle(storage.loadSession(ROW.id))
    await letTimePass()
    expect((await during).error?.message).toMatch(/session table does not exist/)

    database.asleep = false
    const after = settle(storage.loadSession(ROW.id))
    await letTimePass()
    expect((await after).value?.shop).toBe(ROW.shop)
  })

  it('checks the database once for requests that arrive together', async () => {
    const storage = await startServer()
    await letTimePass()
    database.asleep = false
    database.checks = 0

    const requests = [1, 2, 3, 4].map(() => settle(storage.loadSession(ROW.id)))
    await letTimePass()

    const results = await Promise.all(requests)
    expect(results.map((result) => result.value?.shop)).toEqual(Array(4).fill(ROW.shop))
    expect(database.checks).toBe(1)
  })

  it('does not leave the failed startup check as an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      await startServer()
      await letTimePass()
      vi.useRealTimers()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('session storage on a healthy server', () => {
  it('passes a query error on without repeating the query', async () => {
    database.asleep = false
    const storage = await startServer()
    await letTimePass()
    database.checks = 0
    database.session.findUnique.mockRejectedValue(new Error('query failed'))

    const request = settle(storage.loadSession(ROW.id))
    await letTimePass()

    expect((await request).error?.message).toBe('query failed')
    expect(database.session.findUnique).toHaveBeenCalledTimes(1)
    expect(database.checks).toBe(0)
  })
})
