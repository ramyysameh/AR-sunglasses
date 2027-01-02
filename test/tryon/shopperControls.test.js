import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LANGUAGES, useLanguage } from '../../src/support/language.js'
import { createShopperControls } from '../../src/ui/shopperControls.js'

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

function element() {
  const on = {}
  return {
    hidden: true, disabled: false, textContent: '', open: false,
    addEventListener: (type, fn) => { on[type] = fn },
    removeAttribute(name) { delete this[name] },
    click: vi.fn(async () => { on.click?.(); await settle() }),
    showModal() { this.open = true },
    close() { this.open = false; on.close?.() },
  }
}

function setup({ capture = async () => new Blob(['x'], { type: 'image/jpeg' }), phone = false, share, embedded = true } = {}) {
  const els = Object.fromEntries(
    ['controls', 'take-photo', 'add-to-cart', 'notice', 'photo', 'photo-image', 'photo-save', 'photo-back'].map((id) => [id, element()]),
  )
  const links = []
  let receive
  const parent = { postMessage: vi.fn() }
  const win = {
    document: {
      getElementById: (id) => els[id],
      createElement: () => { const link = { click: vi.fn() }; links.push(link); return link },
    },
    matchMedia: () => ({ matches: phone }),
    navigator: share ? { canShare: () => true, share } : {},
    addEventListener: (type, fn) => { receive = fn },
  }
  win.parent = embedded ? parent : win
  win.postMessage = vi.fn()
  const controls = createShopperControls({ win, capture })
  const fromPage = (data, source = parent) => receive({ source, data })
  return { els, links, parent, win, controls, fromPage }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('photo', () => {
  it('is shown first and downloaded on a computer', async () => {
    const { els, links } = setup()
    await els['take-photo'].click()
    expect(els.photo.open).toBe(true)
    expect(els['photo-image'].src).toBe('blob:photo')
    expect(els['photo-save'].textContent).toBe('Save photo')
    await els['photo-save'].click()
    expect(links[0]).toMatchObject({ href: 'blob:photo', download: 'my-try-on.jpg' })
    expect(links[0].click).toHaveBeenCalledOnce()
  })

  it('goes to the share sheet on a phone', async () => {
    const share = vi.fn(async () => {})
    const { els, links } = setup({ phone: true, share })
    await els['take-photo'].click()
    expect(els['photo-save'].textContent).toBe('Save or share')
    await els['photo-save'].click()
    expect(share.mock.calls[0][0].files[0].name).toBe('my-try-on.jpg')
    expect(links).toHaveLength(0)
  })

  it.each([['AbortError', 0], ['NotAllowedError', 1]])('after %s from the share sheet downloads %i time(s)', async (name, downloads) => {
    const { els, links } = setup({ phone: true, share: async () => { throw Object.assign(new Error(), { name }) } })
    await els['take-photo'].click()
    await els['photo-save'].click()
    expect(links).toHaveLength(downloads)
  })

  it('asks the shopper to look at the camera while there are no glasses', async () => {
    const { els } = setup({ capture: async () => null })
    await els['take-photo'].click()
    expect(els.photo.open).toBe(false)
    expect(els.notice.textContent).toMatch(/Look at the camera/)
    expect(els['take-photo'].disabled).toBe(false)
  })

  it('says so when it could not be taken', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { els } = setup({ capture: async () => { throw new Error('x') } })
    await els['take-photo'].click()
    expect(els.notice.textContent).toMatch(/could not be taken/)
    expect(els['take-photo'].disabled).toBe(false)
  })

  it('is let go when the shopper goes back, or the try-on stops', async () => {
    const { els, controls } = setup()
    await els['take-photo'].click()
    await els['photo-back'].click()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:photo')
    await els['take-photo'].click()
    controls.hide()
    expect(els.photo.open).toBe(false)
    expect(els.controls.hidden).toBe(true)
  })
})

describe('add to cart', () => {
  it('appears only once the page says there is something to add', () => {
    const { els, parent, controls, fromPage } = setup()
    controls.show()
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'ar-tryon:hello' }, '*')
    expect(els['add-to-cart'].hidden).toBe(true)
    fromPage({ type: 'ar-tryon:cart' }, {})
    expect(els['add-to-cart'].hidden).toBe(true)
    fromPage({ type: 'ar-tryon:cart' })
    expect(els['add-to-cart'].hidden).toBe(false)
  })

  it('adds once, then leads to the cart', async () => {
    const { els, parent, fromPage } = setup()
    await els['add-to-cart'].click()
    expect(els['add-to-cart'].disabled).toBe(true)
    fromPage({ type: 'ar-tryon:added', ok: true })
    expect(els['add-to-cart']).toMatchObject({ disabled: false, textContent: 'View cart' })
    await els['add-to-cart'].click()
    expect(parent.postMessage.mock.calls.map(([m]) => m.type)).toEqual(['ar-tryon:add', 'ar-tryon:view-cart'])
  })

  it.each([
    [{ error: 'incomplete' }, /choose your options/],
    [{ message: 'Only 1 left' }, /^Only 1 left$/],
    [{}, /could not be added/],
  ])('explains a refusal: %o', (detail, text) => {
    const { els, fromPage } = setup()
    fromPage({ type: 'ar-tryon:added', ok: false, ...detail })
    expect(els.notice.textContent).toMatch(text)
    expect(els['add-to-cart']).toMatchObject({ disabled: false, textContent: '' })
  })

  it('asks nobody when the window is its own page', () => {
    const { win, controls } = setup({ embedded: false })
    controls.show()
    expect(win.postMessage).not.toHaveBeenCalled()
  })
})

describe('in the store’s language', () => {
  const inFrench = { documentElement: {}, body: { querySelectorAll: () => [] } }
  beforeEach(() => useLanguage('fr', inFrench))
  afterEach(() => useLanguage('en', inFrench))

  it('names its buttons and messages, and passes on the store’s own message', async () => {
    const { els, controls, fromPage } = setup()
    controls.show()
    await els['take-photo'].click()
    expect(els['photo-save'].textContent).toBe(LANGUAGES.fr['Save photo'])
    fromPage({ type: 'ar-tryon:cart' })
    fromPage({ type: 'ar-tryon:added', ok: false, message: 'Stock épuisé' })
    expect(els.notice.textContent).toBe('Stock épuisé')
    fromPage({ type: 'ar-tryon:added', ok: true })
    expect(els['add-to-cart'].textContent).toBe(LANGUAGES.fr['View cart'])
    expect(els.notice.textContent).toBe(LANGUAGES.fr['Added to your cart.'])
  })
})
