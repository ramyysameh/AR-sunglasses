import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// The shipped storefront script, run against a fake page (as in tryonVariantScope.test.js).
const liquid = readFileSync(new URL('../extensions/tryon-button/snippets/tryon_core.liquid', import.meta.url), 'utf8')
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))
class Element {}
class HTMLButtonElement {}
const APP = 'https://app.test'

const addButton = (over = {}) => ({
  name: 'add', type: 'submit', disabled: false, getAttribute: () => null, getClientRects: () => [{}], ...over,
})
const productForm = ({ id = '11', button = addButton(), valid = true } = {}) => {
  const form = { checkValidity: () => valid }
  const field = { type: 'hidden', name: 'id', value: id, form }
  form.elements = [field, ...(button ? [button] : [])]
  return field
}

function page({ fields = [productForm()], respond = async () => ({ ok: true }), Shopify } = {}) {
  const listeners = {}
  const source = { postMessage: vi.fn() }
  const root = {
    dataset: { arTryonProductVariants: '11,12' },
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    remove() {}, querySelector: () => null,
  }
  const frame = { contentWindow: source, src: `${APP}/tryon/index.html?shop=s`, closest: () => root }
  const window = {
    Shopify,
    location: { search: '', assign: vi.fn() },
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn) },
  }
  const document = {
    currentScript: { previousElementSibling: null }, readyState: 'complete',
    getElementById: () => null, addEventListener() {},
    querySelectorAll: (selector) => {
      if (selector.includes('[name="id"]')) return fields
      if (selector.includes('.ar-tryon__frame')) return [frame]
      return [root]
    },
  }
  const fetch = vi.fn(respond)
  class FormData { constructor(form) { this.form = form } }
  new Function('window', 'document', 'fetch', 'Element', 'HTMLButtonElement', 'FormData', scriptBody)(
    window, document, fetch, Element, HTMLButtonElement, FormData,
  )
  const send = async (type, over = {}) => {
    source.postMessage.mockClear()
    await Promise.all(listeners.message.map((fn) => fn({ data: { type }, origin: APP, source, ...over })))
    return source.postMessage.mock.calls[0]
  }
  return { send, fetch, window, fields }
}

describe('add to cart from the try-on window', () => {
  it('stays off until the merchant turns it on, also in themes saved before the setting existed', () => {
    for (const block of ['tryon_button', 'tryon_embed']) {
      const source = readFileSync(new URL(`../extensions/tryon-button/blocks/${block}.liquid`, import.meta.url), 'utf8')
      const schema = JSON.parse(source.match(/{% schema %}([\s\S]*?){% endschema %}/)[1])
      expect(schema.settings.find(({ id }) => id === 'show_add_to_cart').default).toBe(false)
    }
    expect(liquid).toContain('{% if settings.show_add_to_cart and request.design_mode != true %}data-ar-tryon-cart="true"{% endif %}')
  })

  it('is offered while the page has a usable Add to cart button', async () => {
    expect(await page().send('ar-tryon:hello')).toEqual([{ type: 'ar-tryon:cart' }, APP])
  })

  it.each([
    ['sold out', [productForm({ button: addButton({ disabled: true }) })]],
    ['marked unavailable', [productForm({ button: addButton({ getAttribute: () => 'true' }) })]],
    ['hidden by a lens picker', [productForm({ button: addButton({ getClientRects: () => [] }) })]],
    ['missing', [productForm({ button: null })]],
    ['another product\'s', [productForm({ id: '999' })]],
  ])('is not offered when that button is %s', async (_, fields) => {
    const { send, fetch } = page({ fields })
    expect(await send('ar-tryon:hello')).toBeUndefined()
    expect((await send('ar-tryon:add'))[0]).toMatchObject({ ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends the page\'s own form, passing over Dawn\'s buttonless installments form', async () => {
    const fields = [productForm({ button: null }), productForm({ id: '12' })]
    const { send, fetch } = page({ fields, Shopify: { routes: { root: '/fr/' } } })
    expect(await send('ar-tryon:add')).toEqual([{ type: 'ar-tryon:added', ok: true }, APP])
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/fr/cart/add.js')
    expect(init.method).toBe('POST')
    expect(init.body.form).toBe(fields[1].form)
  })

  it('passes on why the store refused', async () => {
    const respond = async () => ({ ok: false, json: async () => ({ description: 'Only 1 left' }) })
    expect((await page({ respond }).send('ar-tryon:add'))[0]).toEqual({ type: 'ar-tryon:added', ok: false, message: 'Only 1 left' })
  })

  it('answers when the network fails', async () => {
    const respond = async () => { throw new TypeError('offline') }
    expect((await page({ respond }).send('ar-tryon:add'))[0]).toEqual({ type: 'ar-tryon:added', ok: false })
  })

  it('does not add a form with a required choice still open', async () => {
    const { send, fetch } = page({ fields: [productForm({ valid: false })] })
    expect((await send('ar-tryon:add'))[0]).toEqual({ type: 'ar-tryon:added', ok: false, error: 'incomplete' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('opens the cart', async () => {
    const { send, window } = page()
    await send('ar-tryon:view-cart')
    expect(window.location.assign).toHaveBeenCalledWith('/cart')
  })

  it('ignores other windows and other origins', async () => {
    const { send, fetch } = page()
    await send('ar-tryon:add', { origin: 'https://evil.test' })
    await send('ar-tryon:add', { source: { postMessage() {} } })
    expect(fetch).not.toHaveBeenCalled()
  })
})
