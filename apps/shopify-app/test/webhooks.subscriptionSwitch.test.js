import { beforeEach, expect, it, vi } from 'vitest'

// Monthly -> annual on the same plan: the old subscription's CANCELLED carries
// the same plan name as the new ACTIVE one and can arrive last. No database.
const state = vi.hoisted(() => ({ row: null, payload: null, live: null, adminError: null }))
const shop = 'switch.myshopify.com'

vi.mock('../app/shopify.server.js', () => ({
  apiVersion: '2025-10',
  authenticate: { webhook: async () => ({ shop: 'switch.myshopify.com', payload: { app_subscription: state.payload } }) },
  unauthenticated: {
    admin: async () => {
      if (state.adminError) throw state.adminError
      return { session: { accessToken: 'test-token' } }
    },
  },
}))
vi.mock('../app/db.server.js', () => ({
  default: {
    shopSubscription: {
      findUnique: async () => state.row,
      upsert: async ({ update, create }) => (state.row = state.row ? { ...state.row, ...update } : create),
    },
  },
}))
vi.stubGlobal('fetch', async () =>
  Response.json({ data: { currentAppInstallation: { activeSubscriptions: state.live ? [state.live] : [] } } }))

const { action } = await import('../app/routes/webhooks.app.subscriptions_update.jsx')
const send = (payload) => {
  state.payload = payload
  return action({ request: new Request('https://x/', { method: 'POST' }) })
}

beforeEach(() => Object.assign(state, { row: null, live: null, adminError: null }))

it('keeps the plan active when the old billing period is cancelled last', async () => {
  await send({ name: 'Starter', status: 'ACTIVE' })
  state.live = { name: 'Starter', status: 'ACTIVE' }
  await send({ name: 'Starter', status: 'CANCELLED' })
  expect(state.row).toMatchObject({ shop, planName: 'Starter', status: 'ACTIVE', graceEndsAt: null })
})

it('still records a real cancel, and one Shopify cannot confirm after an uninstall', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const adminError of [null, new Error('uninstalled')]) {
    Object.assign(state, { row: null, live: null, adminError })
    await send({ name: 'Starter', status: 'ACTIVE' })
    expect((await send({ name: 'Starter', status: 'CANCELLED' })).status).toBe(200)
    expect(state.row.status).toBe('CANCELLED')
    expect(state.row.graceEndsAt).not.toBeNull()
  }
  warn.mockRestore()
})
