import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The shipped storefront script, as in tryonVariantScope.test.js.
const liquid = readFileSync(
  new URL('../extensions/tryon-button/snippets/tryon_core.liquid', import.meta.url),
  'utf8',
)
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))

class Element {}
class HTMLButtonElement {}

const AVAILABLE_URL = 'https://app.test/api/tryon-available?shop=s.myshopify.com'

function makeRoot(dataset = { arTryonAvailableUrl: AVAILABLE_URL }) {
  const root = {
    dataset,
    removed: false,
    classList: { contains: (c) => c === 'ar-tryon', add() {}, remove() {}, toggle() {} },
    remove() { root.removed = true },
    querySelector: () => null,
  }
  return root
}

// Runs the script against a fake page whose fetch answers with `respond`.
async function run(root, respond) {
  const requests = []
  const fetch = (url, options) => {
    requests.push({ url, options })
    return respond(url)
  }
  const window = { location: { search: '' }, addEventListener() {} }
  const document = {
    currentScript: { previousElementSibling: root },
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {},
    querySelectorAll: () => [root],
  }
  new Function(
    'window', 'document', 'fetch', 'Element', 'HTMLButtonElement', 'setInterval', 'setTimeout', 'getComputedStyle', scriptBody,
  )(window, document, fetch, Element, HTMLButtonElement, () => 1, (fn) => fn(), () => ({ display: 'block' }))
  // Let the fetch chain settle.
  for (let i = 0; i < 5; i++) await Promise.resolve()
  return requests
}

const json = (status, body) => () => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('try-on buttons on an unpaid store', () => {
  it('removes the buttons when the app says the store is not available', async () => {
    const root = makeRoot()
    const requests = await run(root, json(200, { available: false }))
    expect(requests.map((r) => r.url)).toContain(AVAILABLE_URL)
    expect(root.removed).toBe(true)
    // So the app embed's re-placement observer does not put it back.
    expect(root.dataset.arTryonWithdrawn).toBe('true')
  })

  it('keeps them for a paying store', async () => {
    const root = makeRoot()
    await run(root, json(200, { available: true }))
    expect(root.removed).toBe(false)
  })

  it.each([
    ['a 503', json(503, { error: 'temporarily unavailable' })],
    ['a 404 from an older app', json(404, null)],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('keeps them on %s', async (_case, respond) => {
    const root = makeRoot()
    await run(root, respond)
    expect(root.removed).toBe(false)
  })

  it('asks nothing in the theme editor, where the URL is not rendered', async () => {
    const root = makeRoot({ arTryonDesignMode: 'true' })
    const requests = await run(root, json(200, { available: false }))
    expect(requests).toEqual([])
    expect(root.removed).toBe(false)
  })

  it('renders the URL only outside the theme editor', () => {
    expect(liquid).toMatch(
      /\{% unless request\.design_mode %\}\s*data-ar-tryon-available-url="\{\{ app_origin \}\}\/api\/tryon-available\?shop=\{\{ shop\.permanent_domain \| url_encode \}\}"\s*\{% endunless %\}/,
    )
  })
})
