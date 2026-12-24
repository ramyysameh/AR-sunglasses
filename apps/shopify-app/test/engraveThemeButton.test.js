// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The "See your design" button in the theme snippet (tryon_core.liquid): how
// it is gated, what the iframe is given, and the storefront script's part
// (load engrave-cart.js, keep the designer on the selected variant).

const EXT = join(process.cwd(), 'extensions/tryon-button')
const liquid = readFileSync(join(EXT, 'snippets/tryon_core.liquid'), 'utf8')
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))
const APP = 'https://ar-sunglasses-tryon.vercel.app'
const SHOP = 'luly.myshopify.com'

describe('tryon_core.liquid: engraving gate and iframe', () => {
  it('has its own allowlist, only our dev store for now (kept in step with ENGRAVE_SHOPS)', () => {
    expect(liquid).toContain("{% assign engrave_shops = 'ar-tryon-dev-xbqbnjhd.myshopify.com' | split: ',' %}")
    expect(liquid).toMatch(/engrave_shops contains shop\.permanent_domain/)
    expect(liquid).toMatch(/ENGRAVE_SHOPS/)
  })

  it('shows the button only when the app switched the product on', () => {
    expect(liquid).toContain('product.metafields["$app:tryon"].engrave_on.value == true')
    expect(liquid).toContain('{% if tryon_enabled or photo_tryon or engrave_on %}')
  })

  it('opens the designer with shop, product, variant and language', () => {
    const src = liquid.match(/src="(\{\{ app_origin \}\}\/engrave\/index\.html[^"]+)"/)?.[1]
    expect(src).toBeTruthy()
    expect(src).toContain('shop={{ shop.permanent_domain | url_encode }}')
    expect(src).toContain('productId={{ product_gid | url_encode }}')
    expect(src).toContain('variantId={{ engrave_variant_gid | url_encode }}')
    expect(src).toContain('lang={{ request.locale.iso_code | url_encode }}')
  })

  it('labels come from the extension locales, in English and Arabic', () => {
    expect(liquid).toContain("{{ 'engrave.open' | t }}")
    for (const file of ['en.default.json', 'ar.json']) {
      const strings = JSON.parse(readFileSync(join(EXT, 'locales', file), 'utf8'))
      expect(strings.engrave.open, file).toBeTruthy()
      expect(strings.engrave.dialog_label, file).toBeTruthy()
      expect(strings.engrave.close, file).toBeTruthy()
    }
    const ar = JSON.parse(readFileSync(join(EXT, 'locales', 'ar.json'), 'utf8'))
    expect(ar.engrave.open).toMatch(/[\u0600-\u06FF]/)
  })

  it('keeps the button when the selected variant has no live try-on', () => {
    expect(liquid).toContain('.ar-tryon.ar-tryon--variant-off:not(.ar-tryon--has-photo):not(.ar-tryon--has-engrave)')
  })
})

describe('tryon_core.liquid script: engraving', () => {
  function render() {
    document.head.innerHTML = ''
    document.body.innerHTML = `
      <form action="/cart/add"><select name="id"><option value="11">A</option><option value="12" selected>B</option></select></form>
      <div class="ar-tryon ar-tryon--has-engrave">
        <button class="ar-tryon__open ar-tryon__open--photo ar-tryon__open--engrave" type="button"
          commandfor="tryon-1-engrave" command="show-modal"
          data-ar-engrave-variants="11,12" data-ar-engrave-origin="${APP}" data-ar-engrave-shop="${SHOP}">See your design</button>
        <dialog id="tryon-1" class="ar-tryon__dialog">
          <iframe class="ar-tryon__frame" src="${APP}/tryon/index.html?shop=${SHOP}" allow="camera" loading="lazy"></iframe>
        </dialog>
        <dialog id="tryon-1-engrave" class="ar-tryon__dialog" data-ar-keep-frame>
          <iframe class="ar-tryon__frame" src="${APP}/engrave/index.html?shop=${SHOP}&amp;productId=gid%3A%2F%2Fshopify%2FProduct%2F1&amp;variantId=gid%3A%2F%2Fshopify%2FProductVariant%2F11&amp;lang=ar" loading="lazy"></iframe>
        </dialog>
      </div>`
    const root = document.querySelector('.ar-tryon')
    Object.defineProperty(document, 'currentScript', { value: { previousElementSibling: root }, configurable: true })
    if (typeof HTMLDialogElement.prototype.showModal !== 'function') HTMLDialogElement.prototype.showModal = function () { this.open = true }
    new Function(scriptBody)()
    return root
  }

  afterEach(() => {
    delete document.currentScript
    delete window.ArEngrave
    delete window.__arEngraveLoading
    delete window.__arEngraveListening
  })

  it('loads engrave-cart.js from the app once and starts listening with the shop', () => {
    render()
    const scripts = [...document.head.querySelectorAll('script')].filter((s) => s.src === `${APP}/engrave/engrave-cart.js`)
    expect(scripts).toHaveLength(1)
    const listen = vi.fn()
    window.ArEngrave = { listen }
    scripts[0].onload()
    scripts[0].onload()
    expect(listen).toHaveBeenCalledTimes(1)
    expect(listen).toHaveBeenCalledWith(APP, { shop: SHOP })
  })

  it('points the designer at the variant selected in the product form when opened', () => {
    render()
    document.querySelector('.ar-tryon__open--engrave').click()
    const src = new URL(document.querySelector('#tryon-1-engrave .ar-tryon__frame').getAttribute('src'))
    expect(src.searchParams.get('variantId')).toBe('gid://shopify/ProductVariant/12')
    expect(src.searchParams.get('lang')).toBe('ar')
    expect(src.searchParams.get('shop')).toBe(SHOP)
  })

  it('closing the engraving dialog keeps the same designer iframe (and its preview)', () => {
    render()
    const dialog = document.getElementById('tryon-1-engrave')
    const frame = dialog.querySelector('.ar-tryon__frame')
    const src = frame.getAttribute('src')
    dialog.dispatchEvent(new Event('close'))
    expect(dialog.querySelector('.ar-tryon__frame')).toBe(frame)
    expect(dialog.querySelector('.ar-tryon__frame').getAttribute('src')).toBe(src)
  })

  it('closing the live try-on dialog still swaps its iframe (stops the camera)', () => {
    render()
    const dialog = document.getElementById('tryon-1')
    const frame = dialog.querySelector('.ar-tryon__frame')
    dialog.dispatchEvent(new Event('close'))
    const fresh = dialog.querySelector('.ar-tryon__frame')
    expect(fresh).not.toBe(frame)
    expect(fresh.getAttribute('src')).toBe(frame.getAttribute('src'))
  })

  it('the engraving dialog in the snippet carries data-ar-keep-frame; the camera dialogs do not', () => {
    const dialogs = liquid.match(/<dialog [^>]*>/g)
    const engrave = dialogs.filter((d) => d.includes('engrave_dialog_id'))
    expect(engrave).toHaveLength(1)
    expect(engrave[0]).toContain('data-ar-keep-frame')
    for (const d of dialogs.filter((d) => !d.includes('engrave_dialog_id'))) expect(d).not.toContain('data-ar-keep-frame')
  })
})
