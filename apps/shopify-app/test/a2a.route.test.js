import { describe, it, expect, vi, beforeEach } from 'vitest'

const search = vi.hoisted(() => {
  class AgentInputError extends Error {}
  return { AgentInputError, findTryonFrames: vi.fn(), getTryonLink: vi.fn() }
})
vi.mock('../app/agentSearch.server.js', () => search)
vi.mock('../app/db.server.js', () => ({ default: {} }))

const route = await import('../app/routes/a2a.jsx')
const { resetRateLimits } = await import('../app/mcpRateLimit.server.js')

const body = { jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { role: 'user', messageId: 'm', parts: [{ text: 'round' }] } } }
const post = (payload, headers = {}, raw = false) =>
  route.action({ request: new Request('https://app.example/a2a', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw ? payload : JSON.stringify(payload) }) })

beforeEach(() => {
  resetRateLimits()
  search.findTryonFrames.mockReset()
  search.findTryonFrames.mockResolvedValue({ frames: [], excludedOtherCurrency: 0 })
})

describe('/a2a route', () => {
  it('answers a SendMessage with CORS and no-store', async () => {
    const res = await post(body)
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    const json = await res.json()
    expect(json.result.message.role).toBe('ROLE_AGENT')
  })

  it('400 -32700 for invalid JSON', async () => {
    const res = await post('{not json', {}, true)
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe(-32700)
  })

  it('413 -32600 for a body over 16 KB', async () => {
    const res = await post(JSON.stringify({ ...body, pad: 'x'.repeat(17 * 1024) }), {}, true)
    expect(res.status).toBe(413)
    expect((await res.json()).error.code).toBe(-32600)
  })

  it('413 when content-length already says too big', async () => {
    const res = await post(body, { 'content-length': String(20 * 1024) })
    expect(res.status).toBe(413)
  })

  it('batch is -32600', async () => {
    const res = await post([body])
    expect((await res.json()).error.code).toBe(-32600)
  })

  it('429 -32000 on the 61st request in a minute from one IP', async () => {
    for (let i = 0; i < 60; i += 1) expect((await post(body, { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })).status).toBe(200)
    const res = await post(body, { 'x-forwarded-for': '1.2.3.4' })
    expect(res.status).toBe(429)
    expect((await res.json()).error.code).toBe(-32000)
    expect((await post(body, { 'x-forwarded-for': '5.6.7.8' })).status).toBe(200)
  })

  it('falls back to x-real-ip', async () => {
    for (let i = 0; i < 60; i += 1) await post(body, { 'x-real-ip': '9.9.9.9' })
    expect((await post(body, { 'x-real-ip': '9.9.9.9' })).status).toBe(429)
  })

  it('reads the A2A-Version header (case-insensitive) and rejects a bad one with 400', async () => {
    const bad = await post(body, { 'a2a-version': '0.3' })
    expect(bad.status).toBe(400)
    expect((await bad.json()).error.code).toBe(-32009)
    expect((await post(body, { 'A2A-Version': '1.0' })).status).toBe(200)
    const old = await post({ ...body, method: 'message/send' }, { 'A2A-Version': '0.3' })
    expect((await old.json()).result.kind).toBe('message')
  })

  it('preflight allows A2A-Version and A2A-Extensions, POST only, no credentials', async () => {
    const res = await route.action({ request: new Request('https://app.example/a2a', { method: 'OPTIONS' }) })
    expect(res.headers.get('access-control-allow-headers')).toBe('Content-Type, A2A-Version, A2A-Extensions')
    expect(res.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-credentials')).toBeNull()
  })

  it('500 -32603 when the search blows up unexpectedly', async () => {
    search.findTryonFrames.mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await post(body)
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatchObject({ code: -32603, message: 'Internal error.' })
  })

  it('500 -32603 when reading the body fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const request = new Request('https://app.example/a2a', { method: 'POST', body: '{}' })
    request.text = async () => { throw new Error('stream broke') }
    const res = await route.action({ request })
    expect(res.status).toBe(500)
    expect((await res.json()).error.code).toBe(-32603)
  })

  it('prefers x-vercel-forwarded-for over x-real-ip and x-forwarded-for', async () => {
    const h = { 'x-vercel-forwarded-for': '7.7.7.7', 'x-real-ip': '8.8.8.8', 'x-forwarded-for': '6.6.6.6' }
    for (let i = 0; i < 60; i += 1) await post(body, h)
    expect((await post(body, h)).status).toBe(429)
    expect((await post(body, { 'x-forwarded-for': '6.6.6.6' })).status).toBe(200)
    expect((await post(body, { 'x-real-ip': '8.8.8.8' })).status).toBe(200)
  })

  it('GET is 405 and points at the card', async () => {
    const res = await route.loader({ request: new Request('https://app.example/a2a') })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toMatch(/POST/)
    expect(JSON.stringify(await res.json())).toContain('agent-card.json')
  })

  it('OPTIONS is 204 with CORS (loader and action)', async () => {
    const req = () => new Request('https://app.example/a2a', { method: 'OPTIONS' })
    for (const fn of [route.loader, route.action]) {
      const res = await fn({ request: req() })
      expect(res.status).toBe(204)
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
    }
  })

  it('non-POST on the action is 405', async () => {
    const res = await route.action({ request: new Request('https://app.example/a2a', { method: 'PUT' }) })
    expect(res.status).toBe(405)
  })
})
