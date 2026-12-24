// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The storefront half of custom engraving: public/engrave/engrave-cart.js runs
// on the merchant's product page (loaded by tryon_core.liquid), receives the
// designer iframe's "add" message and puts the design in the Shopify cart.
// Loaded the way a browser would (a plain script, no bundler), with a stand-in
// `module` so the file's CommonJS export is reachable.

const SRC = readFileSync(join(process.cwd(), 'public/engrave/engrave-cart.js'), 'utf8')
const APP = 'https://ar-sunglasses-tryon.vercel.app'
const SHOP = 'luly.myshopify.com'

function load() {
  const module = { exports: {} }
  new Function('module', 'exports', SRC)(module, module.exports)
  return module.exports
}

const ADD = {
  type: 'ar-engrave:add',
  designId: 'd1',
  code: 'LU-7K3Q9',
  token: 'ab12cd34',
  variantId: 'gid://shopify/ProductVariant/42',
  filesUrl: `${APP}/d/ab12cd34`,
}

/** A message event the way the browser delivers it (source = the iframe's window). */
function deliver({ origin = APP, data = ADD, source } = {}) {
  const event = new Event('message')
  Object.defineProperties(event, {
    origin: { value: origin },
    data: { value: data },
    source: { value: source },
  })
  window.dispatchEvent(event)
}

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

/** fetch stand-in: step=cart answers `cart`, /cart/add.js answers `add`. */
function fakeFetch({ cart = reply(200, { ok: true }), add = reply(200, { items: [] }) } = {}) {
  const calls = []
  const fetchImpl = vi.fn(async (url, init) => {
    calls.push({ url, init })
    return String(url).endsWith('/cart/add.js') ? add : cart
  })
  return { fetchImpl, calls }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let stop = () => {}
afterEach(() => {
  stop()
  stop = () => {}
  delete window.ArEngrave
})

describe('engrave-cart.js', () => {
  it('is a UMD script: module.exports in tests, window.ArEngrave in the browser', () => {
    const api = load()
    expect(typeof api.buildCartAdd).toBe('function')
    expect(typeof api.listen).toBe('function')
    new Function(SRC)()
    expect(typeof window.ArEngrave.listen).toBe('function')
  })
})

describe('buildCartAdd', () => {
  it('turns the design into one cart line with exactly the three properties', () => {
    const { buildCartAdd } = load()
    const body = buildCartAdd({
      variantId: 'gid://shopify/ProductVariant/42',
      code: 'LU-7K3Q9',
      token: 'ab12cd34',
      designId: 'd1',
      appOrigin: APP,
    })
    expect(body.items).toHaveLength(1)
    expect(body.items[0].id).toBe(42)
    expect(body.items[0].quantity).toBe(1)
    expect(body.items[0].properties).toEqual({
      Design: 'LU-7K3Q9',
      '_Design files': `${APP}/d/ab12cd34`,
      _design_id: 'd1',
    })
  })
})

describe('listen', () => {
  it('ignores a message from another origin: no fetch, no navigation', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch()
    const go = vi.fn()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go, shop: SHOP })
    deliver({ origin: 'https://evil.example', source })
    await flush()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(go).not.toHaveBeenCalled()
    expect(source.postMessage).not.toHaveBeenCalled()
  })

  it('ignores other message types from the app origin', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch()
    stop = listen(APP, { fetchImpl, go: vi.fn(), shop: SHOP })
    deliver({ data: { ...ADD, type: 'ar-tryon:ready' }, source: { postMessage: vi.fn() } })
    await flush()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('ignores a message whose source is not one of the designer iframes it knows', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch()
    const frame = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go: vi.fn(), shop: SHOP, sources: () => [frame] })
    deliver({ source: { postMessage: vi.fn() } })
    await flush()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('valid message: step=cart first (R12), then /cart/add.js, then go("/cart")', async () => {
    const { listen, buildCartAdd } = load()
    const { fetchImpl, calls } = fakeFetch()
    const go = vi.fn()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go, shop: SHOP })
    deliver({ source })
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/cart'))

    expect(calls).toHaveLength(2)
    expect(calls[0].url).toBe(`${APP}/api/engrave`)
    expect(calls[0].init.method).toBe('POST')
    const form = calls[0].init.body
    expect(form.get('step')).toBe('cart')
    expect(form.get('shop')).toBe(SHOP)
    expect(form.get('designId')).toBe('d1')
    expect(form.get('token')).toBe('ab12cd34')
    expect(form.get('variantId')).toBe('gid://shopify/ProductVariant/42')

    expect(calls[1].url).toBe('/cart/add.js')
    expect(calls[1].init.method).toBe('POST')
    expect(JSON.parse(calls[1].init.body)).toEqual(
      buildCartAdd({ variantId: ADD.variantId, code: ADD.code, token: ADD.token, designId: ADD.designId, appOrigin: APP }),
    )
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'ar-engrave:added', ok: true }, APP)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('step=cart refused: no cart add, no navigation, the iframe hears the code', async () => {
    const { listen } = load()
    const { fetchImpl, calls } = fakeFetch({ cart: reply(409, { code: 'VARIANT_MISMATCH', error: 'changed' }) })
    const go = vi.fn()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go, shop: SHOP })
    deliver({ source })
    await vi.waitFor(() => expect(source.postMessage).toHaveBeenCalled())
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'ar-engrave:added', ok: false, error: 'VARIANT_MISMATCH' }, APP)
    expect(calls.map((c) => c.url)).toEqual([`${APP}/api/engrave`])
    expect(go).not.toHaveBeenCalled()
  })

  it('/cart/add.js fails: no navigation, ok:false CART_FAILED', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch({ add: reply(422, { status: 422, description: 'sold out' }) })
    const go = vi.fn()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go, shop: SHOP })
    deliver({ source })
    await vi.waitFor(() => expect(source.postMessage).toHaveBeenCalled())
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'ar-engrave:added', ok: false, error: 'CART_FAILED' }, APP)
    expect(go).not.toHaveBeenCalled()
  })

  it('a network failure is reported, not thrown', async () => {
    const { listen } = load()
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const go = vi.fn()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go, shop: SHOP })
    deliver({ source })
    await vi.waitFor(() => expect(source.postMessage).toHaveBeenCalled())
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'ar-engrave:added', ok: false, error: 'NETWORK' }, APP)
    expect(go).not.toHaveBeenCalled()
  })

  it('refuses a malformed design without calling anything', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go: vi.fn(), shop: SHOP })
    deliver({ data: { ...ADD, variantId: '42' }, source })
    await vi.waitFor(() => expect(source.postMessage).toHaveBeenCalled())
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'ar-engrave:added', ok: false, error: 'BAD_REQUEST' }, APP)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('handles one add at a time (a double tap adds one line)', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch()
    const go = vi.fn()
    const source = { postMessage: vi.fn() }
    stop = listen(APP, { fetchImpl, go, shop: SHOP })
    deliver({ source })
    deliver({ source })
    await vi.waitFor(() => expect(go).toHaveBeenCalled())
    await flush()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('uses the theme routes root for markets with a language prefix', async () => {
    const { listen } = load()
    const { fetchImpl, calls } = fakeFetch()
    const go = vi.fn()
    stop = listen(APP, { fetchImpl, go, shop: SHOP, root: '/ar/' })
    deliver({ source: { postMessage: vi.fn() } })
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/ar/cart'))
    expect(calls[1].url).toBe('/ar/cart/add.js')
  })

  it('stop() removes the listener', async () => {
    const { listen } = load()
    const { fetchImpl } = fakeFetch()
    listen(APP, { fetchImpl, go: vi.fn(), shop: SHOP })()
    deliver({ source: { postMessage: vi.fn() } })
    await flush()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
