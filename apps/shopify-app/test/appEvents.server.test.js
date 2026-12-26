import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eventHandle, resetAppEventsToken, sendTryonEvent } from '../app/appEvents.server.js'

const base = { shopGid: 'gid://shopify/Shop/7', event: 'opened', visitor: 'v1', productId: 'gid://shopify/Product/42', now: new Date('2026-12-26T10:00:00Z') }
const token = () => Response.json({ access_token: 't', expires_in: 3600 })
const run = (answers, over = {}) => {
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) })
    const next = answers.shift()
    if (next instanceof Error) throw next
    return next
  }
  return sendTryonEvent({ ...base, ...over }, { fetchImpl }).then((sent) => ({ sent, requests }))
}

beforeEach(() => {
  resetAppEventsToken()
  vi.stubEnv('SHOPIFY_API_KEY', 'key')
  vi.stubEnv('SHOPIFY_API_SECRET', 'secret')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('sendTryonEvent', () => {
  it('sends the declared event name, the store and nothing about the shopper', async () => {
    const { sent, requests } = await run([token(), new Response('{}', { status: 202 })])
    expect(sent).toBe(true)
    expect(requests[1].body).toMatchObject({
      shop_id: base.shopGid, event_handle: eventHandle('opened'), timestamp: '2026-12-26T10:00:00.000Z', attributes: { product_id: '42' },
    })
    expect(JSON.stringify(requests[1].body)).not.toContain('v1')
    expect(requests[1].body.idempotency_key.length).toBeLessThanOrEqual(64)
  })
  it('uses one idempotency key per visitor, event and day', async () => {
    const key = async (over) => (await run([token(), new Response('{}', { status: 202 })], over)).requests.at(-1).body.idempotency_key
    const first = await key()
    resetAppEventsToken()
    expect(await key({ now: new Date('2026-12-26T23:00:00Z') })).toBe(first)
    resetAppEventsToken()
    expect(await key({ now: new Date('2026-12-27T00:01:00Z') })).not.toBe(first)
    resetAppEventsToken()
    expect(await key({ visitor: 'v2' })).not.toBe(first)
  })
  it('never throws: a lost event must not lose the count', async () => {
    expect((await run([new Error('offline')])).sent).toBe(false)
    expect((await run([new Response('no', { status: 403 })])).sent).toBe(false)
    expect((await run([token(), new Response('no', { status: 422 })])).sent).toBe(false)
  })
  it('sends nothing for a product view, or without the store id', async () => {
    expect((await run([], { event: 'shown' })).requests).toHaveLength(0)
    expect((await run([], { shopGid: null })).requests).toHaveLength(0)
  })
})
