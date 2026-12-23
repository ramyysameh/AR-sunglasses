import { describe, it, expect, vi } from 'vitest'
import sharp from 'sharp'

// engraveEnabled reads ENGRAVE_SHOPS when the gate module loads.
vi.hoisted(() => {
  process.env.ENGRAVE_SHOPS = 'luly.myshopify.com'
})

const { createFakePrisma } = await import('./helpers/fakePrisma.js')
const {
  getTemplate,
  saveTemplate,
  isSetupComplete,
  setupState,
  setTemplateEnabled,
  uploadTemplatePhoto,
  replaceTemplatePhoto,
  loadEngravingPanel,
  templatePhotoKey,
  ENGRAVE_ON_KEY,
} = await import('../app/engraveTemplates.server.js')

const SHOP = 'luly.myshopify.com'
const OTHER = 'other.myshopify.com'
const P1 = 'gid://shopify/Product/101'
const P2 = 'gid://shopify/Product/102'
const P3 = 'gid://shopify/Product/103'

const PIECE = { shape: 'circle', outerWmm: 30, outerHmm: 30, areaWmm: 26, areaHmm: 26 }
const MARK = { cx: 400, cy: 300, rx: 120, ry: 110, rot: 0 }

/** A template that passes every completeness check. */
async function completeTemplate(db, productId = P1) {
  expect((await saveTemplate(db, { shop: SHOP, productId, fields: PIECE })).errors).toBeNull()
  await db.engraveTemplate.update({
    where: { shop_productId: { shop: SHOP, productId } },
    data: {
      modelPhotoRef: 'engrave/luly.myshopify.com/templates/101/model.jpg',
      modelEllipse: { photoW: 800, photoH: 600 },
      closeupPhotoRef: 'engrave/luly.myshopify.com/templates/101/closeup.jpg',
      closeupMark: { photoW: 800, photoH: 600 },
    },
  })
  const saved = await saveTemplate(db, { shop: SHOP, productId, fields: { modelEllipse: MARK, closeupMark: MARK } })
  expect(saved.errors).toBeNull()
}

function fakeAdmin({ log = [], userErrors = [], products = [], hasNextPage = false } = {}) {
  return {
    log,
    graphql: vi.fn(async (query, opts) => {
      if (query.includes('EngravingProducts')) {
        return { json: async () => ({ data: { products: { nodes: products, pageInfo: { hasNextPage } } } }) }
      }
      log.push({ step: 'metafield', variables: opts?.variables })
      return { json: async () => ({ data: { metafieldsSet: { userErrors } } }) }
    }),
  }
}

/** Wraps the fake so the order of the metafield write and the row update is visible. */
function loggingDb(log) {
  const db = createFakePrisma()
  const update = db.engraveTemplate.update.bind(db.engraveTemplate)
  db.engraveTemplate.update = async (args) => {
    log.push({ step: 'db', data: args.data })
    return update(args)
  }
  return db
}

describe('saveTemplate', () => {
  it('refuses an engraving area wider than the piece, keyed by field, and saves nothing', async () => {
    const db = createFakePrisma()
    const result = await saveTemplate(db, {
      shop: SHOP,
      productId: P1,
      fields: { shape: 'bar', outerWmm: 30, outerHmm: 10, areaWmm: 40, areaHmm: 8 },
    })
    expect(result.errors.areaWmm).toBeTruthy()
    expect(await getTemplate(db, SHOP, P1)).toBeNull()
  })

  it('saves a valid piece, then merges a later partial save', async () => {
    const db = createFakePrisma()
    const first = await saveTemplate(db, {
      shop: SHOP,
      productId: P1,
      fields: { shape: 'bar', outerWmm: '40', outerHmm: '12', areaWmm: '36', areaHmm: '9', holeDmm: '', holeOffsetMm: '' },
    })
    expect(first.errors).toBeNull()
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({
      shape: 'bar', outerWmm: 40, outerHmm: 12, areaWmm: 36, areaHmm: 9, holeDmm: null, holeOffsetMm: null, enabled: false,
    })
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { border: 'ring', mirror: true } })).errors).toBeNull()
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({ shape: 'bar', outerWmm: 40, border: 'ring', mirror: true })
  })

  it('gives a round piece one diameter', async () => {
    const db = createFakePrisma()
    await saveTemplate(db, { shop: SHOP, productId: P1, fields: { shape: 'circle', outerWmm: 25, areaWmm: 21 } })
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({ outerWmm: 25, outerHmm: 25, areaWmm: 21, areaHmm: 21 })
  })

  it('refuses sizes at or below zero, unknown shapes and borders', async () => {
    const db = createFakePrisma()
    const { errors } = await saveTemplate(db, {
      shop: SHOP,
      productId: P1,
      fields: { shape: 'tab', outerWmm: 0, outerHmm: -1, areaWmm: 'x', areaHmm: 5, border: 'zigzag' },
    })
    expect(Object.keys(errors)).toEqual(expect.arrayContaining(['shape', 'outerWmm', 'outerHmm', 'areaWmm', 'border']))
  })

  it('refuses a rim font under 2.2 mm and a hairline at or below zero', async () => {
    const db = createFakePrisma()
    const { errors } = await saveTemplate(db, { shop: SHOP, productId: P1, fields: { ...PIECE, rimFontMm: 2, hairlineMm: 0 } })
    expect(errors.rimFontMm).toBeTruthy()
    expect(errors.hairlineMm).toBeTruthy()
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { ...PIECE, rimFontMm: 2.2 } })).errors).toBeNull()
  })

  it('needs the hang hole wholly inside the piece', async () => {
    const db = createFakePrisma()
    // round 30 mm: a 3 mm hole 1 mm from the top pokes out of the circle
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { ...PIECE, holeDmm: 3, holeOffsetMm: 1 } })).errors.holeDmm).toBeTruthy()
    // bar 40 x 12: hole centre past the bottom edge
    const bar = { shape: 'bar', outerWmm: 40, outerHmm: 12, areaWmm: 30, areaHmm: 8 }
    expect((await saveTemplate(db, { shop: SHOP, productId: P2, fields: { ...bar, holeDmm: 2, holeOffsetMm: 11.5 } })).errors.holeDmm).toBeTruthy()
    // a hole size with no position
    expect((await saveTemplate(db, { shop: SHOP, productId: P2, fields: { ...bar, holeDmm: 2 } })).errors.holeOffsetMm).toBeTruthy()
    // inside, and clear of a 19 mm engraving circle: saved
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { ...PIECE, areaWmm: 19, holeDmm: 3, holeOffsetMm: 3 } })).errors).toBeNull()
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({ holeDmm: 3, holeOffsetMm: 3 })
  })

  it('keeps the hang hole 0.5 mm clear of the engraving area and its border', async () => {
    const db = createFakePrisma()
    // Ø30, 3 mm hole centred 3 mm from the top: hole edge 10.5 mm from the centre.
    const holed = { ...PIECE, holeDmm: 3, holeOffsetMm: 3 }
    // a 26 mm area (r 13) runs into the hole
    const big = await saveTemplate(db, { shop: SHOP, productId: P1, fields: holed })
    expect(big.errors.holeDmm).toMatch(/hole/i)
    // r 10 + 0.5 mm clearance just fits with no border...
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { ...holed, areaWmm: 20 } })).errors).toBeNull()
    // ...but a ring (0.8 mm out) or a double ring (1.6 mm) reaches the hole
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { border: 'ring' } })).errors.holeDmm).toMatch(/border/i)
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { areaWmm: 18.4, border: 'ring' } })).errors).toBeNull()
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { border: 'double' } })).errors.holeDmm).toBeTruthy()
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { areaWmm: 16.8, border: 'double' } })).errors).toBeNull()

    // bar 40 x 14, hole Ø2 centred 2 mm down: the area's top edge must stay ≥ 3.5 mm down
    const bar = { shape: 'bar', outerWmm: 40, outerHmm: 14, areaWmm: 30, holeDmm: 2, holeOffsetMm: 2 }
    expect((await saveTemplate(db, { shop: SHOP, productId: P2, fields: { ...bar, areaHmm: 8 } })).errors.holeDmm).toBeTruthy() // top at 3
    expect((await saveTemplate(db, { shop: SHOP, productId: P2, fields: { ...bar, areaHmm: 7 } })).errors).toBeNull() // top at 3.5
    expect((await saveTemplate(db, { shop: SHOP, productId: P2, fields: { border: 'ring' } })).errors.holeDmm).toBeTruthy()
  })

  it('keeps the area and its border on the piece', async () => {
    const db = createFakePrisma()
    // Ø30 with a 29 mm area: fine bare, a ring would be engraved past the edge (r 14.5 + 0.8)
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { ...PIECE, areaWmm: 29 } })).errors).toBeNull()
    const ring = await saveTemplate(db, { shop: SHOP, productId: P1, fields: { border: 'ring' } })
    expect(ring.errors.areaWmm).toMatch(/border/i)
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { areaWmm: 28.4, border: 'ring' } })).errors).toBeNull()
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { border: 'double' } })).errors.areaWmm).toBeTruthy()
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { areaWmm: 26.8, border: 'double' } })).errors).toBeNull()
    // bar: the height overflows on its own field
    const bar = { shape: 'bar', outerWmm: 40, outerHmm: 12, areaWmm: 30, areaHmm: 11, border: 'ring' }
    const out = await saveTemplate(db, { shop: SHOP, productId: P2, fields: bar })
    expect(out.errors.areaHmm).toMatch(/border/i)
    expect(out.errors.areaWmm).toBeUndefined()
  })

  it('checks marks against the stored photo size and keeps that size with the mark', async () => {
    const db = createFakePrisma()
    await saveTemplate(db, { shop: SHOP, productId: P1, fields: PIECE })
    // no photo yet
    expect((await saveTemplate(db, { shop: SHOP, productId: P1, fields: { modelEllipse: MARK } })).errors.modelEllipse).toBeTruthy()
    await db.engraveTemplate.update({
      where: { shop_productId: { shop: SHOP, productId: P1 } },
      data: { modelPhotoRef: 'k', modelEllipse: { photoW: 800, photoH: 600 } },
    })
    const zero = await saveTemplate(db, { shop: SHOP, productId: P1, fields: { modelEllipse: { ...MARK, rx: 0 } } })
    expect(zero.errors.modelEllipse).toBeTruthy()
    const outside = await saveTemplate(db, { shop: SHOP, productId: P1, fields: { modelEllipse: { ...MARK, cx: 900 } } })
    expect(outside.errors.modelEllipse).toBeTruthy()
    // client-sent photo sizes are ignored: the stored ones are kept
    const ok = await saveTemplate(db, { shop: SHOP, productId: P1, fields: { modelEllipse: JSON.stringify({ ...MARK, photoW: 5000, photoH: 5000 }) } })
    expect(ok.errors).toBeNull()
    expect((await getTemplate(db, SHOP, P1)).modelEllipse).toEqual({ ...MARK, photoW: 800, photoH: 600 })
  })

  it('takes the back option only from the product’s real options', async () => {
    const db = createFakePrisma()
    const options = [{ name: 'Back', values: ['Engraved', 'Blank'] }, { name: 'Chain', values: ['45 cm', '50 cm'] }]
    const bad = await saveTemplate(db, {
      shop: SHOP,
      productId: P1,
      options,
      fields: { ...PIECE, backOptionName: 'Back', backEngravedValue: 'Gold', backBlankValue: 'Blank' },
    })
    expect(bad.errors.backEngravedValue).toBeTruthy()
    const same = await saveTemplate(db, {
      shop: SHOP,
      productId: P1,
      options,
      fields: { ...PIECE, backOptionName: 'Back', backEngravedValue: 'Blank', backBlankValue: 'Blank' },
    })
    expect(same.errors.backBlankValue).toBeTruthy()
    const good = await saveTemplate(db, {
      shop: SHOP,
      productId: P1,
      options,
      fields: { ...PIECE, backOptionName: 'Back', backEngravedValue: 'Engraved', backBlankValue: 'Blank' },
    })
    expect(good.errors).toBeNull()
    // no back option: the values are cleared with it
    await saveTemplate(db, { shop: SHOP, productId: P1, options, fields: { backOptionName: '' } })
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({ backOptionName: null, backEngravedValue: null, backBlankValue: null })
  })
})

describe('isSetupComplete', () => {
  it('is false until sizes, both photos and both marks are there', async () => {
    const db = createFakePrisma()
    expect(isSetupComplete(null)).toBe(false)
    expect(setupState(null)).toBe('none')
    await saveTemplate(db, { shop: SHOP, productId: P1, fields: PIECE })
    let t = await getTemplate(db, SHOP, P1)
    expect(isSetupComplete(t)).toBe(false)
    expect(setupState(t)).toBe('partial')
    const steps = [
      { modelPhotoRef: 'm.jpg' },
      { modelEllipse: { ...MARK, photoW: 800, photoH: 600 } },
      { closeupPhotoRef: 'c.jpg' },
      { closeupMark: { photoW: 800, photoH: 600 } }, // photo stored, not marked yet
    ]
    for (const data of steps) {
      await db.engraveTemplate.update({ where: { shop_productId: { shop: SHOP, productId: P1 } }, data })
      expect(isSetupComplete(await getTemplate(db, SHOP, P1))).toBe(false)
    }
    await db.engraveTemplate.update({
      where: { shop_productId: { shop: SHOP, productId: P1 } },
      data: { closeupMark: { ...MARK, photoW: 800, photoH: 600 } },
    })
    t = await getTemplate(db, SHOP, P1)
    expect(isSetupComplete(t)).toBe(true)
    expect(setupState(t)).toBe('complete')
  })
})

describe('setTemplateEnabled', () => {
  it('refuses NOT_COMPLETE before setup is done, writing nothing', async () => {
    const log = []
    const db = loggingDb(log)
    const admin = fakeAdmin({ log })
    await saveTemplate(db, { shop: SHOP, productId: P1, fields: PIECE })
    log.length = 0
    await expect(setTemplateEnabled({ db, admin, shop: SHOP, productId: P1, enabled: true })).rejects.toMatchObject({ code: 'NOT_COMPLETE' })
    await expect(setTemplateEnabled({ db, admin, shop: SHOP, productId: P2, enabled: true })).rejects.toMatchObject({ code: 'NOT_COMPLETE' })
    expect(log).toEqual([])
    expect((await getTemplate(db, SHOP, P1)).enabled).toBe(false)
  })

  it('writes $app:tryon.engrave_on = "true" before updating the row', async () => {
    const log = []
    const db = loggingDb(log)
    const admin = fakeAdmin({ log })
    await completeTemplate(db)
    log.length = 0
    await setTemplateEnabled({ db, admin, shop: SHOP, productId: P1, enabled: true })
    expect(log.map((e) => e.step)).toEqual(['metafield', 'db'])
    expect(ENGRAVE_ON_KEY).toBe('engrave_on')
    expect(log[0].variables.metafields).toEqual([
      { ownerId: P1, namespace: '$app:tryon', key: 'engrave_on', type: 'boolean', value: 'true' },
    ])
    expect(log[1].data).toEqual({ enabled: true })
    expect((await getTemplate(db, SHOP, P1)).enabled).toBe(true)

    log.length = 0
    await setTemplateEnabled({ db, admin, shop: SHOP, productId: P1, enabled: false })
    expect(log[0].variables.metafields[0].value).toBe('false')
    expect((await getTemplate(db, SHOP, P1)).enabled).toBe(false)
  })

  it('leaves the row alone when Shopify refuses the metafield', async () => {
    const log = []
    const db = loggingDb(log)
    const admin = fakeAdmin({ log, userErrors: [{ field: ['value'], message: 'nope' }] })
    await completeTemplate(db)
    log.length = 0
    await expect(setTemplateEnabled({ db, admin, shop: SHOP, productId: P1, enabled: true })).rejects.toMatchObject({ code: 'METAFIELD_FAILED' })
    expect(log.map((e) => e.step)).toEqual(['metafield'])
    expect((await getTemplate(db, SHOP, P1)).enabled).toBe(false)
  })

  it('refuses shops without the feature and bad product ids', async () => {
    const db = createFakePrisma()
    const admin = fakeAdmin()
    await expect(setTemplateEnabled({ db, admin, shop: OTHER, productId: P1, enabled: false })).rejects.toMatchObject({ code: 'NOT_ENABLED' })
    await expect(setTemplateEnabled({ db, admin, shop: SHOP, productId: '101', enabled: false })).rejects.toMatchObject({ code: 'BAD_PRODUCT' })
    expect(admin.graphql).not.toHaveBeenCalled()
  })
})

describe('template photos', () => {
  const png = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#c0a060' } }).png().toBuffer()

  it('uploadTemplatePhoto stores a normalised JPEG under engrave/<shop>/templates/<product>/<which>.jpg', async () => {
    const put = vi.fn(async () => {})
    const out = await uploadTemplatePhoto({ shop: SHOP, productId: P1, which: 'closeup', bytes: await png(400, 300), put })
    expect(templatePhotoKey(SHOP, P1, 'model')).toBe('engrave/luly.myshopify.com/templates/101/model.jpg')
    expect(out).toEqual({ ref: 'engrave/luly.myshopify.com/templates/101/closeup.jpg', width: 400, height: 300 })
    const [key, bytes, type] = put.mock.calls[0]
    expect(key).toBe(out.ref)
    expect(type).toBe('image/jpeg')
    expect((await sharp(bytes).metadata()).format).toBe('jpeg')
  })

  it('uploadTemplatePhoto refuses unknown photo slots and non-images', async () => {
    const put = vi.fn()
    await expect(uploadTemplatePhoto({ shop: SHOP, productId: P1, which: 'side', bytes: await png(400, 300), put })).rejects.toMatchObject({ code: 'BAD_WHICH' })
    await expect(uploadTemplatePhoto({ shop: SHOP, productId: P1, which: 'model', bytes: Buffer.from('nope'), put })).rejects.toMatchObject({ code: 'BAD_PHOTO' })
    expect(put).not.toHaveBeenCalled()
  })

  it('replaceTemplatePhoto stores the photo size, drops the old mark, and refuses while engraving is on', async () => {
    const db = createFakePrisma()
    const upload = vi.fn(async ({ which }) => ({ ref: `k/${which}.jpg`, width: 640, height: 480 }))
    await expect(replaceTemplatePhoto({ db, shop: SHOP, productId: P1, which: 'model', bytes: Buffer.alloc(10), upload })).rejects.toMatchObject({ code: 'NO_TEMPLATE' })
    await completeTemplate(db)
    await replaceTemplatePhoto({ db, shop: SHOP, productId: P1, which: 'model', bytes: Buffer.alloc(10), upload })
    expect(await getTemplate(db, SHOP, P1)).toMatchObject({ modelPhotoRef: 'k/model.jpg', modelEllipse: { photoW: 640, photoH: 480 } })
    expect(isSetupComplete(await getTemplate(db, SHOP, P1))).toBe(false)

    await db.engraveTemplate.update({ where: { shop_productId: { shop: SHOP, productId: P1 } }, data: { enabled: true } })
    upload.mockClear()
    await expect(replaceTemplatePhoto({ db, shop: SHOP, productId: P1, which: 'closeup', bytes: Buffer.alloc(10), upload })).rejects.toMatchObject({ code: 'TURN_OFF_FIRST' })
    expect(upload).not.toHaveBeenCalled()
  })

  it('replaceTemplatePhoto refuses a photo over 10 MB unread', async () => {
    const db = createFakePrisma()
    await saveTemplate(db, { shop: SHOP, productId: P1, fields: PIECE })
    const upload = vi.fn()
    await expect(
      replaceTemplatePhoto({ db, shop: SHOP, productId: P1, which: 'model', bytes: Buffer.alloc(10 * 1024 * 1024 + 1), upload }),
    ).rejects.toMatchObject({ code: 'PHOTO_TOO_BIG' })
    expect(upload).not.toHaveBeenCalled()
  })
})

describe('loadEngravingPanel', () => {
  it('is null for a shop without the feature (no Shopify call)', async () => {
    const admin = fakeAdmin()
    expect(await loadEngravingPanel({ db: createFakePrisma(), admin, shop: OTHER })).toBeNull()
    expect(admin.graphql).not.toHaveBeenCalled()
  })

  it("lists the shop's products with their setup state", async () => {
    const db = createFakePrisma()
    await completeTemplate(db, P1)
    await db.engraveTemplate.update({ where: { shop_productId: { shop: SHOP, productId: P1 } }, data: { enabled: true } })
    await saveTemplate(db, { shop: SHOP, productId: P2, fields: PIECE })
    // another shop's template for P3 must not leak in
    await db.engraveTemplate.upsert({
      where: { shop_productId: { shop: OTHER, productId: P3 } },
      create: { shop: OTHER, productId: P3, ...PIECE, enabled: true },
      update: {},
    })
    const admin = fakeAdmin({
      products: [
        { id: P1, title: 'Medallion', featuredMedia: { preview: { image: { url: 'https://cdn/x.jpg' } } } },
        { id: P2, title: 'Bar tag', featuredMedia: null },
        { id: P3, title: 'Plate' },
      ],
      hasNextPage: true,
    })
    const panel = await loadEngravingPanel({ db, admin, shop: SHOP })
    expect(panel.hasMore).toBe(true)
    expect(panel.products).toEqual([
      { productId: P1, title: 'Medallion', image: 'https://cdn/x.jpg', setup: 'complete', enabled: true },
      { productId: P2, title: 'Bar tag', image: null, setup: 'partial', enabled: false },
      { productId: P3, title: 'Plate', image: null, setup: 'none', enabled: false },
    ])
  })
})
