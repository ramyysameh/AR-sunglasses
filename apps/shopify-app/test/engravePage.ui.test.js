// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The shopper's designer page (public/engrave/index.html + engrave.js), driven
// in jsdom. The page's markup is loaded as is, then engrave.js is run the way
// the browser runs it (a plain script) with a stand-in `module`, so the test
// can start it with a fake fetch and a spy for the message to the theme.

const read = (name) => readFileSync(join(process.cwd(), 'public/engrave', name), 'utf8')
const HTML = read('index.html')
const JS = read('engrave.js')

const SHOP = 'luly.myshopify.com'
const PRODUCT = 'gid://shopify/Product/123'
const PAGE_VARIANT = 'gid://shopify/ProductVariant/1'
const PICKED_VARIANT = 'gid://shopify/ProductVariant/2'

const CONFIG = { shape: 'circle', hasBackOption: true, rimText: true, styles: ['ruqaa', 'naskh', 'kufi', 'latin'] }
const PREVIEW = {
  designId: 'design-1',
  code: 'LU-7K3Q9',
  token: 'tok-123',
  variantId: PICKED_VARIANT,
  price: { amount: '590.0', currencyCode: 'EGP' },
  previews: { model: 'https://s3.test/model.jpg', front: 'https://s3.test/front.jpg', back: 'https://s3.test/back.jpg' },
}

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

function mount({ config = CONFIG, configStatus = 200, preview = reply(200, PREVIEW), lang = 'en' } = {}) {
  document.documentElement.innerHTML = new DOMParser().parseFromString(HTML, 'text/html').documentElement.innerHTML
  const posts = []
  const fetchImpl = vi.fn(async (url, init) => {
    if (!init || !init.method || init.method === 'GET') return reply(configStatus, config)
    posts.push(init.body)
    return typeof preview === 'function' ? preview(init.body) : preview
  })
  const post = vi.fn()
  const module = { exports: {} }
  new Function('module', 'exports', JS)(module, module.exports)
  const search = `?${new URLSearchParams({ shop: SHOP, productId: PRODUCT, variantId: PAGE_VARIANT, lang })}`
  const page = module.exports.start({ search, fetchImpl, post })
  const $ = (id) => document.getElementById(id)
  const choose = (id) => {
    const input = $(id)
    input.checked = true
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const type = (id, value) => {
    const input = $(id)
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  return { page, $, choose, type, fetchImpl, posts, post }
}

/** Visible = neither it nor an ancestor carries the hidden attribute. */
const shown = (el) => {
  for (let n = el; n; n = n.parentElement) if (n.hidden) return false
  return true
}

afterEach(() => {
  document.documentElement.innerHTML = '<head></head><body></body>'
})

describe('designer page: loading', () => {
  it('asks the API what this product offers (GET shop + productId)', async () => {
    const { page, fetchImpl } = mount()
    await page.ready
    const [url] = fetchImpl.mock.calls[0]
    const u = new URL(url, 'https://app.test')
    expect(u.pathname).toBe('/api/engrave')
    expect(u.searchParams.get('shop')).toBe(SHOP)
    expect(u.searchParams.get('productId')).toBe(PRODUCT)
  })

  it('offers the API styles in the style pickers', async () => {
    const { page, $ } = mount()
    await page.ready
    expect([...$('front-style').options].map((o) => o.value)).toEqual(['ruqaa', 'naskh', 'kufi', 'latin'])
  })

  it('every text input writes in either direction (dir="auto")', async () => {
    const { page } = mount()
    await page.ready
    const inputs = document.querySelectorAll('input[type="text"], textarea')
    expect(inputs.length).toBeGreaterThan(0)
    for (const input of inputs) expect(input.getAttribute('dir')).toBe('auto')
  })

  it('every input has a label', async () => {
    const { page } = mount()
    await page.ready
    for (const input of document.querySelectorAll('input, select, textarea')) {
      const labelled = input.labels?.length > 0 || input.getAttribute('aria-label') || input.getAttribute('aria-labelledby')
      expect(labelled, input.id || input.name).toBeTruthy()
    }
  })

  it('Arabic: lang=ar turns the page right-to-left with Arabic labels', async () => {
    const { page, $ } = mount({ lang: 'ar' })
    await page.ready
    expect(document.documentElement.getAttribute('lang')).toBe('ar')
    expect(document.documentElement.getAttribute('dir')).toBe('rtl')
    expect($('show').textContent).toMatch(/[\u0600-\u06FF]/)
  })

  it('shows the localised NOT_SET_UP message when the product is not set up', async () => {
    const { page, $ } = mount({ config: { code: 'NOT_SET_UP', error: 'x' }, configStatus: 404 })
    await page.ready
    // A config failure keeps the form away.
    expect(shown($('designer'))).toBe(false)
    expect($('error').textContent).toBe(page.STRINGS.en.errors.NOT_SET_UP)
  })
})

describe('designer page: faces', () => {
  it('back defaults to Blank, which hides the back inputs; switching shows them', async () => {
    const { page, $, choose } = mount()
    await page.ready
    expect($('back-kind-blank').checked).toBe(true)
    expect(shown($('back-text-fields'))).toBe(false)
    expect(shown($('back-photo-fields'))).toBe(false)
    choose('back-kind-text')
    expect(shown($('back-text-fields'))).toBe(true)
    choose('back-kind-blank')
    expect(shown($('back-text-fields'))).toBe(false)
    expect(shown($('back-photo-fields'))).toBe(false)
  })

  it('submitting with Blank back sends back: {kind:"blank"} and the text front', async () => {
    const { page, $, choose, type, posts } = mount()
    await page.ready
    choose('front-kind-text')
    type('front-text', 'Layla')
    $('front-style').value = 'latin'
    choose('back-kind-text')
    choose('back-kind-blank')
    $('show').click()
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    const form = posts[0]
    expect(form.get('step')).toBe('preview')
    expect(form.get('shop')).toBe(SHOP)
    expect(form.get('productId')).toBe(PRODUCT)
    expect(form.get('variantId')).toBe(PAGE_VARIANT)
    expect(JSON.parse(form.get('back'))).toEqual({ kind: 'blank' })
    expect(JSON.parse(form.get('front'))).toEqual({ kind: 'text', text: 'Layla', style: 'latin' })
    expect(form.get('frontPhoto')).toBe(null)
    expect(form.get('backPhoto')).toBe(null)
  })

  it('sends the date line only when one is typed', async () => {
    const { page, $, choose, type, posts } = mount()
    await page.ready
    choose('front-kind-text')
    type('front-text', 'أحمد')
    type('front-date', '2026')
    $('front-style').value = 'ruqaa'
    $('show').click()
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    expect(JSON.parse(posts[0].get('front'))).toEqual({ kind: 'text', text: 'أحمد', style: 'ruqaa', dateLine: '2026' })
  })

  it('hides rim text when the product config says rimText: false', async () => {
    const { page, $, choose } = mount({ config: { ...CONFIG, shape: 'bar', rimText: false } })
    await page.ready
    choose('front-kind-photo')
    expect(shown($('front-photo-fields'))).toBe(true)
    expect(shown($('front-rim'))).toBe(false)
  })

  it('shows rim text on a round piece', async () => {
    const { page, $, choose } = mount()
    await page.ready
    choose('front-kind-photo')
    expect(shown($('front-rim'))).toBe(true)
  })

  it('hides the back Photo / Name choices when hasBackOption is false', async () => {
    const { page, $ } = mount({ config: { ...CONFIG, hasBackOption: false } })
    await page.ready
    expect(shown($('back-kind-photo'))).toBe(false)
    expect(shown($('back-kind-text'))).toBe(false)
    expect($('back-kind-blank').checked).toBe(true)
  })

  it('refuses brackets before sending anything (UNSUPPORTED_CHAR)', async () => {
    const { page, $, choose, type, posts } = mount()
    await page.ready
    choose('front-kind-text')
    type('front-text', 'Layla (Mum)')
    $('show').click()
    await vi.waitFor(() => expect(shown($('error'))).toBe(true))
    expect($('error').textContent).toMatch(/\(/)
    expect(posts).toHaveLength(0)
  })

  it('asks for a photo when the photo face has none', async () => {
    const { page, $, choose, posts } = mount()
    await page.ready
    choose('front-kind-photo')
    $('show').click()
    await vi.waitFor(() => expect(shown($('error'))).toBe(true))
    expect(posts).toHaveLength(0)
  })
})

describe('designer page: errors', () => {
  const rimTooLong = () => reply(422, { code: 'RIM_TOO_LONG', error: "doesn't fit", maxChars: 24 })

  async function submitText(m) {
    await m.page.ready
    m.choose('front-kind-text')
    m.type('front-text', 'Layla')
    m.$('show').click()
    await vi.waitFor(() => expect(shown(m.$('error'))).toBe(true))
  }

  it('RIM_TOO_LONG shows the English message with maxChars', async () => {
    const m = mount({ preview: rimTooLong() })
    await submitText(m)
    expect(m.$('error').textContent).toContain('24')
    expect(m.$('error').textContent).toMatch(/around the photo/i)
  })

  it('RIM_TOO_LONG in Arabic', async () => {
    const m = mount({ preview: rimTooLong(), lang: 'ar' })
    await submitText(m)
    expect(m.$('error').textContent).toContain('24')
    expect(m.$('error').textContent).toMatch(/[\u0600-\u06FF]/)
  })

  it('every API code has an English and an Arabic message', async () => {
    const m = mount()
    await m.page.ready
    const codes = [
      'BAD_REQUEST', 'BAD_DESIGN', 'BAD_PHOTO', 'VARIANT_NOT_FOUND', 'NOT_ENABLED', 'NOT_SET_UP', 'NOT_FOUND',
      'BACK_UNAVAILABLE', 'VARIANT_MISMATCH', 'PHOTO_REFUSED', 'EMPTY_LINE_ART', 'TEXT_EMPTY', 'TEXT_TOO_LONG',
      'UNSUPPORTED_CHAR', 'RIM_TOO_LONG', 'RIM_NOT_SUPPORTED', 'LIMIT_CLIENT', 'LIMIT_SHOP', 'LIMIT_REACHED',
      'SETUP_ERROR', 'SERVER_ERROR', 'AI_FAILED', 'UNAVAILABLE', 'CART_FAILED', 'NETWORK',
    ]
    const { STRINGS } = m.page
    for (const lang of ['en', 'ar']) {
      for (const code of codes) expect(STRINGS[lang].errors[code], `${lang} ${code}`).toBeTruthy()
    }
  })

  it('an unknown code falls back to the generic message, never the raw code', async () => {
    const m = mount({ preview: reply(500, { code: 'SOMETHING_NEW', error: 'x' }) })
    await submitText(m)
    expect(m.$('error').textContent).not.toContain('SOMETHING_NEW')
    expect(m.$('error').textContent.length).toBeGreaterThan(5)
  })
})

describe('designer page: result and add to cart', () => {
  async function showResult(m) {
    await m.page.ready
    m.choose('front-kind-text')
    m.type('front-text', 'Layla')
    m.$('show').click()
    await vi.waitFor(() => expect(shown(m.$('result'))).toBe(true))
  }

  it('shows the model picture first, then Front / Back close-ups', async () => {
    const m = mount()
    await showResult(m)
    expect(m.$('preview-img').getAttribute('src')).toBe(PREVIEW.previews.model)
    m.$('view-front').click()
    expect(m.$('preview-img').getAttribute('src')).toBe(PREVIEW.previews.front)
    expect(m.$('view-front').getAttribute('aria-pressed')).toBe('true')
    m.$('view-back').click()
    expect(m.$('preview-img').getAttribute('src')).toBe(PREVIEW.previews.back)
  })

  it('the Add to cart button carries the price of the server-picked variant', async () => {
    const m = mount()
    await showResult(m)
    const expected = new Intl.NumberFormat('en', { style: 'currency', currency: 'EGP' }).format(590)
    expect(m.$('add').textContent).toContain(expected)
  })

  it('"Add to cart" posts exactly one ar-engrave:add with the preview response values (R9 variant)', async () => {
    const m = mount()
    await showResult(m)
    m.$('add').click()
    m.$('add').click()
    expect(m.post).toHaveBeenCalledTimes(1)
    expect(m.post).toHaveBeenCalledWith({
      type: 'ar-engrave:add',
      designId: 'design-1',
      code: 'LU-7K3Q9',
      token: 'tok-123',
      variantId: PICKED_VARIANT,
      filesUrl: `${window.location.origin}/d/tok-123`,
    })
  })

  it('a refused add (ar-engrave:added ok:false) shows the message and lets the shopper retry', async () => {
    const m = mount()
    await showResult(m)
    m.$('add').click()
    m.page.onParentMessage({ type: 'ar-engrave:added', ok: false, error: 'VARIANT_MISMATCH' })
    expect(shown(m.$('error'))).toBe(true)
    expect(m.$('error').textContent).toBe(m.page.STRINGS.en.errors.VARIANT_MISMATCH)
    expect(m.$('add').disabled).toBe(false)
    m.$('add').click()
    expect(m.post).toHaveBeenCalledTimes(2)
  })

  it('"Change design" goes back to the form with the inputs kept', async () => {
    const m = mount()
    await showResult(m)
    m.$('change').click()
    expect(shown(m.$('designer'))).toBe(true)
    expect(shown(m.$('result'))).toBe(false)
    expect(m.$('front-text').value).toBe('Layla')
  })
})
