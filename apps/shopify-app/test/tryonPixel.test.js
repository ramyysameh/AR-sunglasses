import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { EVENT_NAMES, reportFor } from '../extensions/tryon-pixel/src/reports.js'
import { eventHandle } from '../app/appEvents.server.js'
import { tryonCore } from './helpers/tryonCore.js'

const settings = { shop: 's.myshopify.com', key: 'k' }
const base = { clientId: 'c1' }
const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the web pixel', () => {
  it('reports views and openings published by the try-on button', () => {
    expect(reportFor({ ...base, name: 'ar_tryon:opened', customData: { productId: '42' } }, settings))
      .toEqual({ ...settings, event: 'opened', clientId: 'c1', productIds: ['42'] })
    expect(reportFor({ ...base, name: 'ar_tryon:shown', customData: { productId: 42 } }, settings)).toMatchObject({ event: 'shown', productIds: ['42'] })
  })
  it('reports carts and purchases by product number only', () => {
    expect(reportFor({ ...base, name: 'product_added_to_cart', data: { cartLine: { merchandise: { product: { id: '42' }, price: { amount: 99 } } } } }, settings))
      .toEqual({ ...settings, event: 'cart', clientId: 'c1', productIds: ['42'] })
    const checkout = { email: 'a@b.c', phone: '1', order: { id: '9' }, totalPrice: { amount: 5 }, lineItems: [{ variant: { product: { id: '42' } } }, { variant: { product: { id: 'gid://shopify/Product/7' } } }, { variant: null }, { variant: { product: { id: '42' } } }] }
    const report = reportFor({ ...base, name: 'checkout_completed', data: { checkout } }, settings)
    expect(report).toEqual({ ...settings, event: 'purchase', clientId: 'c1', productIds: ['42', '7'] })
  })
  it('reports nothing it cannot use', () => {
    expect(reportFor({ ...base, name: 'page_viewed' }, settings)).toBe(null)
    expect(reportFor({ name: 'ar_tryon:opened', customData: { productId: '42' } }, settings)).toBe(null)
    expect(reportFor({ ...base, name: 'ar_tryon:opened' }, settings)).toBe(null)
    expect(reportFor({ ...base, name: 'ar_tryon:opened', customData: { productId: '42' } }, {})).toBe(null)
    expect(reportFor({ ...base, name: 'checkout_completed', data: {} }, settings)).toBe(null)
  })
  it('asks for analytics consent and nothing more', () => {
    const toml = file('extensions/tryon-pixel/shopify.extension.toml')
    expect(toml).toContain('analytics = true')
    expect(toml).toContain('marketing = false')
    expect(toml).toContain('sale_of_data = "disabled"')
  })
})

describe('names that must agree across files', () => {
  const button = tryonCore
  const app = file('shopify.app.toml')
  it('pixel, storefront script and app origin', () => {
    expect(EVENT_NAMES).toEqual(expect.arrayContaining(['ar_tryon:shown', 'ar_tryon:opened']))
    expect(button).toContain("'ar_tryon:' + kind")
    const origin = app.match(/application_url = "([^"]+)"/)[1]
    expect(file('extensions/tryon-pixel/src/index.js')).toContain(`${origin}/api/tryon-events`)
  })
  it('the new permissions are optional, so existing merchants are not asked again', () => {
    expect(app).toMatch(/^scopes = "write_products,write_metaobjects,write_metaobject_definitions"$/m)
    expect(app).toMatch(/^optional_scopes = \[ "write_pixels", "read_customer_events" \]$/m)
  })
  it('declared App Events match what the server sends', () => {
    const declared = [...file('extensions/tryon-app-events/shopify.extension.toml').matchAll(/^name = "([^"]+)"$/gm)].map((match) => match[1])
    expect(declared).toEqual(['opened', 'cart', 'purchase'].map(eventHandle))
  })
})
