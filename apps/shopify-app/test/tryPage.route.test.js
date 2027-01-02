import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

let loaderData
vi.mock('react-router', async (orig) => ({ ...(await orig()), useLoaderData: () => loaderData }))
vi.mock('../app/db.server.js', () => ({ default: {} }))
const loadTryonPage = vi.fn()
vi.mock('../app/tryonPage.server.js', () => ({ loadTryonPage }))

const mod = await import('../app/routes/try.$store.$handle.jsx')

const TRYON = {
  status: 200,
  kind: 'tryon',
  shop: 'gripz-co.myshopify.com',
  storeName: 'Gripz',
  title: 'Classic Aviator',
  imageUrl: 'https://cdn.example.com/a.jpg',
  imageAlt: 'Aviator',
  productGid: 'gid://shopify/Product/111',
  onlineStoreUrl: 'https://shop.example.com/products/classic-aviator',
  cartBase: 'https://shop.example.com',
  variants: [
    { id: 'gid://shopify/ProductVariant/501', numericId: '501', title: 'Gold' },
    { id: 'gid://shopify/ProductVariant/502', numericId: '502', title: 'Silver' },
  ],
  size: 1.6,
  pageUrl: 'https://ar-sunglasses-tryon.vercel.app/try/gripz-co/classic-aviator',
}
const UNAVAILABLE = { status: 200, kind: 'unavailable', storeName: 'Gripz', linkUrl: 'https://shop.example.com/' }

const run = (url = 'https://ar-sunglasses-tryon.vercel.app/try/gripz-co/classic-aviator', headers = {}) =>
  mod.loader({
    request: new Request(url, { headers }),
    params: { store: 'gripz-co', handle: 'classic-aviator' },
  })
const render = (data) => {
  loaderData = data
  return renderToStaticMarkup(createElement(mod.default))
}

beforeEach(() => loadTryonPage.mockReset())

describe('loader', () => {
  it('throws a 404 Response', async () => {
    loadTryonPage.mockResolvedValue({ status: 404 })
    const thrown = await run().catch((e) => e)
    expect(thrown).toBeInstanceOf(Response)
    expect(thrown.status).toBe(404)
  })

  it('passes the request context through', async () => {
    loadTryonPage.mockResolvedValue(TRYON)
    await run('https://x.test/try/gripz-co/classic-aviator?size=1.6&utm_source=chatgpt.com', { referer: 'https://claude.ai/' })
    const arg = loadTryonPage.mock.calls[0][0]
    expect(arg.store).toBe('gripz-co')
    expect(arg.handle).toBe('classic-aviator')
    expect(arg.searchParams.get('size')).toBe('1.6')
    expect(arg.referer).toBe('https://claude.ai/')
    expect(arg.now).toBeInstanceOf(Date)
    expect(arg.crawler).toBe(false)
  })

  it('says when the visitor is a crawler', async () => {
    loadTryonPage.mockResolvedValue(TRYON)
    await run(undefined, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' })
    expect(loadTryonPage.mock.calls[0][0].crawler).toBe(true)
  })

  it.each([TRYON, UNAVAILABLE])('sets Cache-Control private, no-store (%#)', async (data) => {
    loadTryonPage.mockResolvedValue(data)
    const res = await run()
    expect(res.init.headers['Cache-Control']).toBe('private, no-store')
    expect(res.data).toEqual(data)
    expect(mod.headers()['Cache-Control']).toBe('private, no-store')
  })
})

describe('try-on page', () => {
  it('renders heading, iframe, variants, buy, view and credit', () => {
    const html = render(TRYON)
    expect(html).toContain('Try on Classic Aviator from Gripz')
    const src = `/tryon/index.html?shop=gripz-co.myshopify.com&amp;productId=${encodeURIComponent(TRYON.productGid)}&amp;gscale=1.6&amp;src=page`
    expect(html).toContain(`src="${src}"`)
    expect(html).toContain('allow="camera; fullscreen; web-share"')
    expect(html.match(/<option/g)).toHaveLength(2)
    expect(html).toContain('Buy at Gripz')
    expect(html).toContain('href="https://shop.example.com/cart/501:1"')
    expect(html).toContain('View product')
    expect(html).toContain(`href="${TRYON.onlineStoreUrl}"`)
    expect(html).toContain('Virtual try-on by AR Try-on')
    expect(html).toContain('href="https://apps.shopify.com/ar-try-on?utm_source=shopper-tryon&amp;utm_medium=credit"')
  })

  it('has no model= in the iframe src and no dangerous html besides JSON-LD', () => {
    const html = render(TRYON)
    expect(html).not.toMatch(/model=/)
    expect(html.match(/<script/g)).toHaveLength(1)
  })

  it('emits JSON-LD with a ViewAction', () => {
    const html = render(TRYON)
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]
    const ld = JSON.parse(json)
    expect(ld['@type']).toBe('Product')
    expect(ld.name).toBe('Classic Aviator')
    expect(ld.image).toBe(TRYON.imageUrl)
    expect(ld.url).toBe(TRYON.onlineStoreUrl)
    expect(ld.potentialAction).toEqual({
      '@type': 'ViewAction',
      name: 'Virtual try-on with your camera',
      description: 'See this frame on your own face, live, in the browser. No app needed.',
      target: TRYON.pageUrl,
      provider: { '@type': 'Organization', name: 'AR Try-on by Zendo Labs', url: 'https://zendolabs.org/ar-try-on/' },
    })
  })

  it('escapes < in the JSON-LD and in the page text', () => {
    const html = render({ ...TRYON, title: '</script><b>' })
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]
    expect(json).toContain('\\u003c/script>')
    expect(json).not.toContain('<')
    expect(html).not.toContain('<b>')
    expect(html.match(/<\/script>/g)).toHaveLength(1)
  })

  it('renders the featured image as a poster', () => {
    const html = render(TRYON)
    expect(html).toContain(`<img class="tp-poster" src="${TRYON.imageUrl}" alt="Aviator"/>`)
    expect(render({ ...TRYON, imageUrl: null })).not.toContain('<img')
  })

  it('single variant: no select, Buy link present', () => {
    const html = render({ ...TRYON, variants: [TRYON.variants[1]] })
    expect(html).not.toContain('<select')
    expect(html).toContain('href="https://shop.example.com/cart/502:1"')
  })

  it('all variants sold out: no Buy, View product present', () => {
    const html = render({ ...TRYON, variants: [] })
    expect(html).not.toContain('Buy at')
    expect(html).not.toContain('<select')
    expect(html).toContain('View product')
  })

  it('renders the unavailable page with no iframe', () => {
    const html = render(UNAVAILABLE)
    expect(html).toContain('View this product at Gripz')
    expect(render({ ...UNAVAILABLE, storeName: undefined })).toContain('>View this product<')
    expect(html).toContain("Try-on isn&#x27;t available right now")
    expect(html).toContain('href="https://shop.example.com/"')
    expect(html).not.toContain('<iframe')
  })
})

describe('meta', () => {
  it('builds title, description and canonical', () => {
    const tags = mod.meta({ data: TRYON })
    expect(tags).toContainEqual({ title: 'Try on Classic Aviator | Gripz' })
    expect(tags).toContainEqual({
      name: 'description',
      content: 'See Classic Aviator on your own face with your camera, then buy it at Gripz.',
    })
    expect(tags).toContainEqual({ tagName: 'link', rel: 'canonical', href: TRYON.onlineStoreUrl })
  })

  it('unavailable pages get a title, noindex and no canonical', () => {
    const tags = mod.meta({ data: UNAVAILABLE })
    expect(tags).toContainEqual({ name: 'robots', content: 'noindex' })
    expect(tags).toContainEqual({ title: "Try-on isn't available right now" })
    expect(tags.some((t) => t.rel === 'canonical')).toBe(false)
  })

  it('titles the 404 page', () => {
    expect(mod.meta({ data: undefined })).toContainEqual({ title: 'Page not found' })
  })
})
