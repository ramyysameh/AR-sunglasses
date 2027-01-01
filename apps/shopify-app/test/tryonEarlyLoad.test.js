import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// The shipped storefront script, run against a fake page (as in tryonWindowCart.test.js).
const liquid = readFileSync(new URL('../extensions/tryon-button/snippets/tryon_core.liquid', import.meta.url), 'utf8')
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))
class Element {}
class HTMLButtonElement {}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

async function visit({ readyState = 'interactive', display = 'block', variantOff = false, designMode = false, respond = async () => ({ ok: true, json: async () => ({ available: true }) }) } = {}) {
  const onLoad = []
  const live = { loading: 'lazy' }
  const photo = { loading: 'lazy' }
  const dialogs = {
    live: { showModal() {}, querySelector: () => live },
    photo: { showModal() {}, querySelector: () => photo },
  }
  const link = { closest: () => root, getAttribute: (name) => (name === 'data-ar-tryon-dialog' ? 'live' : null) }
  const classes = new Set(['ar-tryon', ...(variantOff ? ['ar-tryon--variant-off'] : [])])
  const root = {
    dataset: designMode
      ? { arTryonDesignMode: 'true' }
      : { arTryonProduct: '1', arTryonInstalledUrl: 'https://app.test/installed', arTryonAvailableUrl: 'https://app.test/available' },
    classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    remove: vi.fn(),
    querySelector: (selector) => (selector === 'a.ar-tryon__open' ? link : null),
  }
  const window = { addEventListener: (type, fn) => { if (type === 'load') onLoad.push(fn) } }
  const document = {
    currentScript: { previousElementSibling: root }, readyState,
    getElementById: (id) => dialogs[id] ?? null, querySelectorAll: () => [root], addEventListener() {},
  }
  new Function('window', 'document', 'fetch', 'getComputedStyle', 'Element', 'HTMLButtonElement', scriptBody)(
    window, document, vi.fn(respond), () => ({ display }), Element, HTMLButtonElement,
  )
  await settle()
  const beforeLoad = live.loading
  onLoad.forEach((fn) => fn())
  await settle()
  return { beforeLoad, live: live.loading, photo: photo.loading }
}

describe('loading the try-on before it is opened', () => {
  // Chrome 159 loads a lazy iframe in a closed dialog only once the dialog
  // opens, which put every download and GPU warm-up after the shopper's tap.
  it('starts once the product page itself has loaded, for the live try-on only', async () => {
    expect(await visit()).toEqual({ beforeLoad: 'lazy', live: 'eager', photo: 'lazy' })
  })

  it('starts at once when the page has already loaded', async () => {
    expect((await visit({ readyState: 'complete' })).beforeLoad).toBe('eager')
  })

  it('still starts when the app does not answer', async () => {
    expect((await visit({ respond: async () => { throw new TypeError('offline') } })).live).toBe('eager')
  })

  it.each([
    ['the store has no active plan', { respond: async () => ({ ok: true, json: async () => ({ available: false }) }) }],
    ['the button is hidden', { display: 'none' }],
    ['the selected variant has no try-on', { variantOff: true }],
    ['the page is in the theme editor', { designMode: true }],
  ])('does not start when %s', async (_, options) => {
    expect((await visit(options)).live).toBe('lazy')
  })
})
