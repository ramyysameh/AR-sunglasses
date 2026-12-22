import { describe, it, expect, vi, beforeEach } from 'vitest'

let appProxyResult = { session: { shop: 'demo.myshopify.com' } }

vi.mock('../app/shopify.server', () => ({
  authenticate: {
    public: { appProxy: async () => appProxyResult },
  },
}))

const { loader } = await import('../app/routes/proxy.try-on.$.jsx')

const ask = (query = '') => loader({
  request: new Request(`https://app.test/proxy/try-on/x${query}`, { headers: { referer: 'https://chatgpt.com/' } }),
})

describe('GET /proxy/try-on/*', () => {
  beforeEach(() => {
    appProxyResult = { session: { shop: 'demo.myshopify.com' } }
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('answers 401 when the proxy request has no session', async () => {
    appProxyResult = { session: undefined }
    expect((await ask()).status).toBe(401)
  })

  it('returns the liquid body for a verified request', async () => {
    const res = await ask('?utm_source=chatgpt.com')
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/liquid')
    expect(await res.text()).toBe('<p>AR Try-on proxy ok {{ shop.name }}</p>')
  })

  it('redirects to a missing product with ?redirect=1', async () => {
    const res = await ask('?redirect=1')
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('/products/does-not-exist')
  })
})
