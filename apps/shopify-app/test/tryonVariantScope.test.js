import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// The shipped storefront script, as in tryonBlockDedupe.test.js.
const liquid = readFileSync(
  new URL('../extensions/tryon-button/snippets/tryon_core.liquid', import.meta.url),
  'utf8',
)
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))

class Element {}
class HTMLButtonElement {}

function classes(initial = []) {
  const set = new Set(['ar-tryon', ...initial])
  return {
    set,
    contains: (c) => set.has(c),
    toggle: (c, on) => (on ? set.add(c) : set.delete(c)),
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
  }
}

// A product with variants 11 (Candy Pink), 12 and 13; try-on only on 11.
function makeRoot({ scope = '11', rendered = '11', off = false } = {}) {
  return {
    dataset: {
      arTryonVariants: scope,
      arTryonVariant: rendered,
      arTryonProductVariants: '11,12,13',
    },
    classList: classes(off ? ['ar-tryon--variant-off'] : []),
    remove() {},
    querySelector: () => null,
  }
}

function makePage({ root, search = '', fields = [] }) {
  const listeners = {}
  const timers = []
  const window = {
    location: { search },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn) },
  }
  const document = {
    currentScript: { previousElementSibling: root },
    readyState: 'complete',
    getElementById: () => null,
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn) },
    querySelectorAll: (selector) => {
      if (selector.includes('[name="id"]')) return fields
      if (selector.includes('data-ar-tryon-variants')) return [root]
      return [root]
    },
  }
  const fire = (type) => (listeners[type] || []).forEach((fn) => fn({ target: null }))
  const run = () => new Function(
    'window', 'document', 'fetch', 'Element', 'HTMLButtonElement', 'setInterval', 'setTimeout', 'getComputedStyle', scriptBody,
  )(
    window, document, () => Promise.resolve(), Element, HTMLButtonElement,
    (fn) => { timers.push(fn); return timers.length },
    (fn) => fn(),
    () => ({ display: 'block' }),
  )
  return { window, document, fields, fire, run, timers }
}

const isOff = (root) => root.classList.contains('ar-tryon--variant-off')

describe('variant-scoped try-on button', () => {
  it('shows the button when the selected variant has try-on', () => {
    const root = makeRoot({ off: false })
    const page = makePage({ root, fields: [{ type: 'hidden', value: '11' }] })
    page.run()
    expect(isOff(root)).toBe(false)
  })

  it('hides it when the shopper switches to a variant without try-on', () => {
    const root = makeRoot()
    const field = { type: 'hidden', value: '11' }
    const page = makePage({ root, fields: [field] })
    page.run()

    field.value = '12'
    page.fire('change')
    expect(isOff(root)).toBe(true)

    field.value = '11'
    page.fire('variant:update')
    expect(isOff(root)).toBe(false)
  })

  it('follows ?variant= when the theme has no product form field', () => {
    const root = makeRoot({ rendered: '11' })
    const page = makePage({ root, search: '?variant=13' })
    page.run()
    expect(isOff(root)).toBe(true)
  })

  it('ignores another product\'s form on the page', () => {
    const root = makeRoot({ rendered: '11' })
    const page = makePage({ root, fields: [{ type: 'hidden', value: '999' }] })
    page.run()
    expect(isOff(root)).toBe(false)
  })

  it('skips unchecked variant radios', () => {
    const root = makeRoot({ rendered: '11' })
    const page = makePage({
      root,
      fields: [
        { type: 'radio', checked: false, value: '11' },
        { type: 'radio', checked: true, value: '12' },
      ],
    })
    page.run()
    expect(isOff(root)).toBe(true)
  })

  it('starts one poll for themes that change variant without an event', () => {
    const root = makeRoot()
    const field = { type: 'hidden', value: '11' }
    const page = makePage({ root, fields: [field] })
    page.run()
    expect(page.timers).toHaveLength(1)

    field.value = '13'
    page.timers[0]()
    expect(isOff(root)).toBe(true)
  })

  it('still reports the install when the page opens on a variant without try-on', () => {
    const root = makeRoot({ off: true, rendered: '12' })
    root.dataset.arTryonInstalledUrl = 'https://app.test/api/tryon-installed?shop=s&productId=p'
    const fetch = vi.fn(() => Promise.resolve())
    const page = makePage({ root, fields: [{ type: 'hidden', value: '12' }] })
    new Function(
      'window', 'document', 'fetch', 'Element', 'HTMLButtonElement', 'setInterval', 'setTimeout', 'getComputedStyle', scriptBody,
    )(
      page.window, page.document, fetch, Element, HTMLButtonElement, () => 1, (fn) => fn(),
      // Hidden only by the variant class: the embed itself is on.
      () => ({ display: root.classList.contains('ar-tryon--variant-off') ? 'none' : 'block' }),
    )
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(isOff(root)).toBe(true)
  })
})
