import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The shipped storefront script, run against a fake page (as in tryonAvailableButton.test.js).
const liquid = readFileSync(new URL('../extensions/tryon-button/snippets/tryon_core.liquid', import.meta.url), 'utf8')
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))
class Element {}
class HTMLButtonElement {}

const DATASET = {
  arTryonAvailableUrl: 'https://app.test/api/tryon-available?shop=s.myshopify.com',
  arTryonInstalledUrl: 'https://app.test/api/tryon-installed',
  arTryonProduct: '42',
  arTryonProductTitle: 'Classic Aviator',
}

async function page({ flags = {}, dataset = DATASET, consent = true, gtag = true, dataLayer, hidden = false, variantOff = false, privacy = 'ready', respond } = {}) {
  const sent = { published: [], gtag: [], layer: dataLayer }
  const listeners = {}
  const classes = new Set(['ar-tryon', ...(variantOff ? ['ar-tryon--variant-off'] : [])])
  const dialog = { open: false, showModal() { dialog.open = true } }
  const root = {
    dataset: { ...dataset },
    classList: {
      contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    remove() {}, querySelector: () => null,
  }
  const link = Object.assign(new Element(), {
    closest: (s) => (s === '.ar-tryon' ? root : s.startsWith('a.') ? link : null),
    getAttribute: (name) => (name === 'data-ar-tryon-dialog' ? 'd1' : null),
  })
  const customerPrivacy = { analyticsProcessingAllowed: () => consent }
  const Shopify = {
    analytics: { publish: (name, data) => sent.published.push([name, data]) },
    ...(privacy === 'ready' ? { customerPrivacy } : {}),
    ...(privacy === 'load' ? { loadFeatures: (_f, done) => { Shopify.customerPrivacy = customerPrivacy; done() } } : {}),
  }
  const window = { location: { search: '' }, Shopify, addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn) } }
  if (gtag) window.gtag = (...args) => sent.gtag.push(args)
  if (dataLayer) window.dataLayer = dataLayer
  const document = {
    currentScript: { previousElementSibling: root }, readyState: 'complete',
    getElementById: () => dialog, addEventListener() {}, querySelectorAll: () => [root],
  }
  const fetch = respond ?? (async () => ({ ok: true, json: async () => ({ available: true, ...flags }) }))
  new Function('window', 'document', 'fetch', 'Element', 'HTMLButtonElement', 'setInterval', 'setTimeout', 'getComputedStyle', scriptBody)(
    window, document, fetch, Element, HTMLButtonElement, () => 1, (fn) => fn(), () => ({ display: hidden ? 'none' : 'block' }),
  )
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  await settle()
  const open = async () => {
    const event = { target: link, preventDefault() {}, stopPropagation() {} }
    for (const fn of listeners.click) fn(event)
    await settle()
  }
  return { sent, open, dialog, window, root }
}

describe('try-on tracking on the storefront', () => {
  it('sends nothing at all unless the merchant switched it on', async () => {
    const { sent, open, dialog } = await page()
    await open()
    expect(dialog.open).toBe(true)
    expect(sent.published).toEqual([])
    expect(sent.gtag).toEqual([])
  })

  it('publishes the view and the opening to the pixel', async () => {
    const { sent, open } = await page({ flags: { analytics: true } })
    expect(sent.published).toEqual([['ar_tryon:shown', { productId: '42' }]])
    await open()
    expect(sent.published).toEqual([['ar_tryon:shown', { productId: '42' }], ['ar_tryon:opened', { productId: '42' }]])
    expect(sent.gtag).toEqual([])
  })

  it('counts a view only when the shopper can see the button', async () => {
    expect((await page({ flags: { analytics: true }, hidden: true })).sent.published).toEqual([])
    expect((await page({ flags: { analytics: true }, variantOff: true })).sent.published).toEqual([])
  })

  it('counts the view when the shopper picks a variant that has try-on', async () => {
    const { sent, window, root } = await page({
      flags: { analytics: true }, variantOff: true,
      dataset: { ...DATASET, arTryonVariants: '2', arTryonVariant: '1', arTryonProductVariants: '1,2' },
    })
    expect(sent.published).toEqual([])
    root.dataset.arTryonVariant = '2'
    window.__arTryonSyncVariants()
    for (let i = 0; i < 12; i++) await Promise.resolve()
    expect(sent.published).toEqual([['ar_tryon:shown', { productId: '42' }]])
  })

  it('does not send a second opening while the dialog is already open', async () => {
    const { sent, open } = await page({ flags: { analytics: true } })
    await open()
    await open()
    expect(sent.published.filter(([name]) => name === 'ar_tryon:opened')).toHaveLength(1)
  })

  it('sends the opening to the store Google tag, with consent', async () => {
    const { sent, open } = await page({ flags: { google: true } })
    expect(sent.gtag).toEqual([])
    await open()
    expect(sent.gtag).toEqual([['event', 'ar_tryon_open', { product_id: '42', product_name: 'Classic Aviator' }]])
    expect(sent.published).toEqual([])
  })

  it('loads the consent API when the page has not', async () => {
    const { sent, open } = await page({ flags: { google: true }, privacy: 'load' })
    await open()
    expect(sent.gtag).toHaveLength(1)
  })

  it('sends Google nothing without consent, or when consent cannot be read', async () => {
    for (const options of [{ consent: false }, { privacy: 'none' }, { privacy: 'load', consent: false }]) {
      const { sent, open } = await page({ flags: { google: true }, ...options })
      await open()
      expect(sent.gtag).toEqual([])
    }
  })

  it('uses Tag Manager when there is no gtag, and stays quiet when there is neither', async () => {
    const layer = []
    const first = await page({ flags: { google: true }, gtag: false, dataLayer: layer })
    await first.open()
    expect(layer).toEqual([{ event: 'ar_tryon_open', product_id: '42', product_name: 'Classic Aviator' }])
    const second = await page({ flags: { google: true }, gtag: false })
    await second.open()
    expect(second.window.dataLayer).toBeUndefined()
  })

  it('opens try-on as usual when the app or a tracker is broken', async () => {
    const down = await page({ respond: async () => { throw new TypeError('Failed to fetch') } })
    await down.open()
    expect(down.dialog.open).toBe(true)
    const broken = await page({ flags: { analytics: true, google: true } })
    broken.window.gtag = () => { throw new Error('tag broke') }
    broken.window.Shopify.analytics.publish = () => { throw new Error('pixel broke') }
    await broken.open()
    expect(broken.dialog.open).toBe(true)
  })

  it('never tracks in the theme editor', async () => {
    const { sent, open } = await page({ flags: { analytics: true, google: true }, dataset: { arTryonDesignMode: 'true', arTryonProduct: '42' } })
    await open()
    expect(sent.published).toEqual([])
    expect(sent.gtag).toEqual([])
  })
})
