import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The shipped collection-page files, run together in a simulated page.
const read = (path) => readFileSync(new URL(`../extensions/tryon-button/${path}`, import.meta.url), 'utf8')
const embed = read('blocks/tryon_embed.liquid')
const collection = read('snippets/tryon_collection.liquid')
const shared = read('snippets/tryon_shared.liquid')
const sharedScript = shared.slice(shared.indexOf('<script>') + 8, shared.indexOf('</script>'))
const cardScript = read('assets/tryon-collection.js')

const ENGINE = 'https://app.test/tryon/index.html?shop=s.myshopify.com&gscale=1&productId='
const OWN = `
  <div id="ar-tryon-collection" data-products-url="https://app.test/api/tryon-products?shop=s" data-engine-url="${ENGINE}" data-page-url="https://app.test/try/s/">
    <template><div class="ar-tryon ar-tryon--card"><a class="ar-tryon__open" data-ar-tryon-dialog="ar-tryon-dialog-collection"><span>Try on</span></a></div></template>
    <dialog id="ar-tryon-dialog-collection" class="ar-tryon__dialog"><button class="ar-tryon__close"></button><iframe class="ar-tryon__frame" loading="lazy"></iframe></dialog>
  </div>`
// Cards as themes build them: link around the image, one stretched link beside
// it (Dawn, Horizon), and a card that is itself the link.
const wrapped = (handle) => `<li class="card"><a href="/collections/all/products/${handle}?pos=1"><img></a><h3><a href="/products/${handle}">${handle} title</a></h3></li>`
const stretched = (handle) => `<li class="card"><div class="media"><img></div><a class="cover" href="/products/${handle}"></a><p>$10</p></li>`
const linkCard = (handle) => `<a class="card" href="/en/products/${handle}"><img><span>${handle} title</span></a>`

let dom
async function open(cards, { answer = { available: true, products: { one: '1', two: '2' } }, menu = '', size = [300, 300] } = {}) {
  const [width, height] = size
  dom = new JSDOM(`<nav>${menu}</nav><main><ul id="grid">${cards}</ul></main>${OWN}`, { url: 'https://store.test/collections/all', runScripts: 'outside-only', pretendToBeVisual: true })
  const { window } = dom
  window.Element.prototype.getBoundingClientRect = function () {
    return { left: 0, top: 0, right: width, bottom: height, width, height }
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')) }
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  window.fetch = vi.fn(async () => ({ ok: true, json: async () => answer }))
  window.Shopify = { analytics: { publish: vi.fn() } }
  window.eval(sharedScript)
  window.eval(cardScript)
  await settle()
  return window
}
const settle = () => new Promise((done) => setTimeout(done, 260))
const buttons = (window) => [...window.document.querySelectorAll('.ar-tryon--card')]
const click = (window, target, over = {}) => {
  const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, ...over })
  target.dispatchEvent(event)
  return event
}
afterEach(() => dom?.window.close())

describe('try-on button on collection cards', () => {
  it.each([['a link around the image', wrapped], ['a stretched link', stretched], ['a card that is a link', linkCard]])(
    'adds one button to each card with try-on, and none to the rest: %s', async (_name, card) => {
      const window = await open(card('one') + card('plain') + card('two'))
      expect(buttons(window).map((el) => el.dataset.arTryonProduct)).toEqual(['1', '2'])
      for (const el of buttons(window)) expect(el.closest('.card')).not.toBeNull()
    })

  it('opens the try-on for the card’s own product, and not the product page', async () => {
    const window = await open(linkCard('one') + linkCard('two'))
    const event = click(window, buttons(window)[1].querySelector('span'))
    expect(event.defaultPrevented).toBe(true)
    const dialog = window.document.querySelector('dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('iframe').src).toBe(`${ENGINE}${encodeURIComponent('gid://shopify/Product/2')}`)
    expect(dialog.querySelectorAll('iframe')).toHaveLength(1)
    dialog.close()
    click(window, buttons(window)[0].querySelector('a'))
    expect(window.document.querySelector('iframe').src).toContain(encodeURIComponent('gid://shopify/Product/1'))
  })

  it('opens with the Space key, and lets Ctrl+click go to the try-on page', async () => {
    const window = await open(wrapped('one'))
    const link = buttons(window)[0].querySelector('a')
    expect(link.href).toBe('https://app.test/try/s/one?utm_source=store')
    expect(link.getAttribute('aria-label')).toBe('Try on: one title')
    expect(click(window, link, { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(window.document.querySelector('iframe').getAttribute('src')).toBeNull()
    link.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    expect(window.document.querySelector('dialog').open).toBe(true)
    expect(window.document.querySelector('iframe').src).toContain('Product%2F1')
  })

  it('follows “load more”, filters and cards a theme reuses for another product', async () => {
    const window = await open(wrapped('plain'))
    const grid = window.document.getElementById('grid')
    grid.insertAdjacentHTML('beforeend', wrapped('one'))
    await settle()
    expect(buttons(window).map((el) => el.dataset.arTryonProduct)).toEqual(['1'])
    for (const a of grid.lastElementChild.querySelectorAll('a:not(.ar-tryon__open)')) a.href = '/products/two'
    grid.insertAdjacentHTML('beforeend', wrapped('plain'))
    await settle()
    expect(buttons(window).map((el) => el.dataset.arTryonProduct)).toEqual(['2'])
    grid.innerHTML = wrapped('one') + wrapped('two')
    await settle()
    expect(buttons(window)).toHaveLength(2)
  })

  it('names the product by its heading, not by a quick view link or the whole card', async () => {
    const window = await open(`<li class="card"><a href="/products/one"><img alt="Side view"></a><a href="/products/one">Quick view</a><h3>\n  Classic \n Aviator </h3></li>
      <li class="card"><a href="/products/two"><img alt="Round Black"><div>Round Black <s>$20</s> $10</div></a></li>`)
    expect(buttons(window).map((el) => el.dataset.arTryonProductTitle)).toEqual(['Classic Aviator', 'Round Black'])
  })

  it('shrinks on small pictures, skips icons, and stays above a picture the theme lifts', async () => {
    let window = await open(wrapped('one'), { size: [146, 78] })
    expect(buttons(window)[0].classList.contains('ar-tryon--small')).toBe(true)
    expect(buttons(window)[0].style.display).toBe('')
    window.close()
    window = await open(wrapped('one'), { size: [220, 80] })
    expect(buttons(window)[0].classList.contains('ar-tryon--small')).toBe(true)
    window.close()
    window = await open(wrapped('one'), { size: [60, 60] })
    expect(buttons(window)[0].style.display).toBe('none')
    window.close()
    window = await open('<li class="card"><a href="/products/one"><div style="z-index:10;position:relative"><img></div></a></li>')
    expect(buttons(window)[0].style.zIndex).toBe('10')
    expect(buttons(window)[0].classList.contains('ar-tryon--small')).toBe(false)
  })

  it('leaves menus alone, and adds nothing without a plan or an answer', async () => {
    expect(buttons(await open(wrapped('plain'), { menu: wrapped('one') }))).toHaveLength(0)
    dom.window.close()
    expect(buttons(await open(wrapped('one'), { answer: { available: false, products: {} } }))).toHaveLength(0)
    dom.window.close()
    expect(buttons(await open(wrapped('one'), { answer: null }))).toHaveLength(0)
  })

  it('reports an opened try-on only when the merchant switched analytics on', async () => {
    let window = await open(wrapped('one'))
    click(window, buttons(window)[0].querySelector('a'))
    await settle()
    expect(window.Shopify.analytics.publish).not.toHaveBeenCalled()
    window.close()
    window = await open(wrapped('one'), { answer: { available: true, analytics: true, products: { one: '1' } } })
    click(window, buttons(window)[0].querySelector('a'))
    await settle()
    expect(window.Shopify.analytics.publish.mock.calls).toEqual([['ar_tryon:opened', { productId: '1' }]])
  })
})

describe('the switch', () => {
  it('is off by default and loads only on collection pages', () => {
    const { settings } = JSON.parse(embed.match(/{% schema %}([\s\S]*?){% endschema %}/)[1])
    expect(settings.find(({ id }) => id === 'show_on_collections').default).toBe(false)
    expect(embed).toMatch(/{% if block\.settings\.show_on_collections and request\.page_type == 'collection' %}\s*{% render 'tryon_collection'/)
  })

  it.each(['tryon_embed', 'tryon_button'])('%s keeps to the 6 headings and notes Shopify accepts', (block) => {
    const { settings } = JSON.parse(read(`blocks/${block}.liquid`).match(/{% schema %}([\s\S]*?){% endschema %}/)[1])
    expect(settings.filter(({ type }) => type === 'header' || type === 'paragraph').length).toBeLessThanOrEqual(6)
  })

  it('renders what the script looks for', () => {
    for (const part of ['id="ar-tryon-collection"', 'data-products-url=', 'data-engine-url=', 'data-page-url=', '<template>', 'ar-tryon--card', "'tryon-collection.js' | asset_url"]) {
      expect(collection).toContain(part)
    }
    expect(collection.match(/ar-tryon-dialog-collection/g).length).toBeGreaterThanOrEqual(3)
  })
})
