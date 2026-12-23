import { describe, it, expect, vi } from 'vitest'
import sharp from 'sharp'

vi.hoisted(() => {
  process.env.ENGRAVE_SHOPS = 'luly.myshopify.com'
})

const { createFakePrisma } = await import('./helpers/fakePrisma.js')
const { getTemplate } = await import('../app/engraveTemplates.server.js')
const { previewTemplate, setupErrorMessage, handleEngravingAction, loadProductForSetup } = await import('../app/engraveSetup.server.js')

const SHOP = 'luly.myshopify.com'
const P1 = 'gid://shopify/Product/101'
const photo = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#d8c08a' } }).jpeg().toBuffer()

const TEMPLATE = {
  shop: SHOP,
  productId: P1,
  shape: 'circle',
  outerWmm: 30,
  outerHmm: 30,
  areaWmm: 26,
  areaHmm: 26,
  holeDmm: null,
  holeOffsetMm: null,
  border: 'ring',
  includeOutline: true,
  mirror: false,
  hairlineMm: 0.1,
  rimFontMm: 2.6,
  modelPhotoRef: 'm.jpg',
  modelEllipse: { cx: 300, cy: 200, rx: 60, ry: 55, rot: 5, photoW: 600, photoH: 400 },
  closeupPhotoRef: 'c.jpg',
  closeupMark: { cx: 300, cy: 300, rx: 250, ry: 250, rot: 0, photoW: 600, photoH: 600 },
  enabled: false,
}

const form = (fields) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  return f
}

describe('previewTemplate', () => {
  it('draws the sample name on both photos as JPEG data URLs', async () => {
    const photos = { 'm.jpg': await photo(600, 400), 'c.jpg': await photo(600, 600) }
    const out = await previewTemplate({ template: TEMPLATE, readObject: async (k) => photos[k] })
    for (const url of [out.onModel, out.closeUp]) {
      expect(url).toMatch(/^data:image\/jpeg;base64,/)
      const meta = await sharp(Buffer.from(url.split(',')[1], 'base64')).metadata()
      expect(meta.format).toBe('jpeg')
    }
  }, 30000)

  it('refuses an unfinished setup and a missing photo', async () => {
    await expect(previewTemplate({ template: { ...TEMPLATE, closeupMark: { photoW: 600, photoH: 600 } } })).rejects.toMatchObject({ code: 'NOT_COMPLETE' })
    await expect(previewTemplate({ template: TEMPLATE, readObject: async () => null })).rejects.toMatchObject({ code: 'PHOTO_MISSING' })
  }, 30000)
})

describe('setupErrorMessage', () => {
  it('turns engine codes into merchant sentences', () => {
    for (const code of ['HOLE_COLLISION', 'BAD_MARK', 'BAD_TEMPLATE', 'RIM_TOO_LONG', 'NOT_COMPLETE', 'TURN_OFF_FIRST']) {
      expect(setupErrorMessage(code)).not.toMatch(/Something went wrong/)
    }
    expect(setupErrorMessage('HOLE_COLLISION')).toMatch(/hang hole/)
    expect(setupErrorMessage('WHATEVER')).toMatch(/Something went wrong/)
  })
})

describe('handleEngravingAction', () => {
  const product = { id: P1, title: 'Medallion', image: null, options: [{ name: 'Back', values: ['Engraved', 'Blank'] }] }
  const loadProduct = async () => product

  it('refuses everything for a shop without custom engraving', async () => {
    const db = createFakePrisma()
    const out = await handleEngravingAction({ form: form({ intent: 'save-piece', shape: 'circle' }), db, admin: {}, shop: 'x.myshopify.com', productId: P1, deps: { loadProduct } })
    expect(out).toMatchObject({ ok: false, code: 'NOT_ENABLED' })
    expect(db.engraveTemplate.rows).toHaveLength(0)
  })

  it('saves the piece with field errors, then without', async () => {
    const db = createFakePrisma()
    const bad = await handleEngravingAction({
      form: form({ intent: 'save-piece', shape: 'circle', outerWmm: '30', areaWmm: '40', backOptionName: '' }),
      db, admin: {}, shop: SHOP, productId: P1, deps: { loadProduct },
    })
    expect(bad).toMatchObject({ ok: false, errors: { areaWmm: expect.any(String) } })
    const good = await handleEngravingAction({
      form: form({
        intent: 'save-piece', shape: 'circle', outerWmm: '30', areaWmm: '26', holeDmm: '', holeOffsetMm: '',
        border: 'ring', includeOutline: 'true', mirror: 'false', hairlineMm: '0.1', rimFontMm: '2.6',
        backOptionName: 'Back', backEngravedValue: 'Engraved', backBlankValue: 'Blank',
      }),
      db, admin: {}, shop: SHOP, productId: P1, deps: { loadProduct },
    })
    expect(good).toMatchObject({ ok: true })
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({ outerHmm: 30, backOptionName: 'Back', border: 'ring' })
  })

  it('maps an engine error from the preview to a readable message', async () => {
    const db = createFakePrisma()
    const preview = async () => {
      throw Object.assign(new Error('x'), { code: 'HOLE_COLLISION' })
    }
    const out = await handleEngravingAction({ form: form({ intent: 'preview' }), db, admin: {}, shop: SHOP, productId: P1, deps: { preview } })
    expect(out).toMatchObject({ ok: false, code: 'HOLE_COLLISION', error: setupErrorMessage('HOLE_COLLISION') })
  })

  it('save-mark needs a saved piece and a stored photo size', async () => {
    const db = createFakePrisma()
    const ellipse = JSON.stringify({ cx: 10, cy: 10, rx: 5, ry: 5, rot: 0 })
    expect(await handleEngravingAction({ form: form({ intent: 'save-mark', which: 'model', ellipse }), db, admin: {}, shop: SHOP, productId: P1 }))
      .toMatchObject({ ok: false, code: 'NO_TEMPLATE' })
    await db.engraveTemplate.upsert({
      where: { shop_productId: { shop: SHOP, productId: P1 } },
      create: { ...TEMPLATE, modelEllipse: { photoW: 600, photoH: 400 } },
      update: {},
    })
    expect(await handleEngravingAction({ form: form({ intent: 'save-mark', which: 'model', ellipse }), db, admin: {}, shop: SHOP, productId: P1 }))
      .toMatchObject({ ok: true, which: 'model' })
    expect((await getTemplate(db, SHOP, P1)).modelEllipse).toEqual({ cx: 10, cy: 10, rx: 5, ry: 5, rot: 0, photoW: 600, photoH: 400 })
  })
})

describe('loadProductForSetup', () => {
  it("returns the product's real options and values", async () => {
    const admin = {
      graphql: async () => ({
        json: async () => ({
          data: { product: { id: P1, title: 'Medallion', options: [{ name: 'Back', optionValues: [{ name: 'Engraved' }, { name: 'Blank' }] }] } },
        }),
      }),
    }
    expect(await loadProductForSetup(admin, P1)).toEqual({
      id: P1, title: 'Medallion', image: null, options: [{ name: 'Back', values: ['Engraved', 'Blank'] }],
    })
  })
})
