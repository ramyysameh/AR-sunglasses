import { describe, it, expect, vi, beforeEach } from 'vitest'

// Route-level tests for the storefront engraving API. Every paid or remote
// dependency (OpenAI line art, S3, Shopify Admin, the database) is mocked; the
// pure pieces (variant pick, font style list, photo sniffing) are real.

const h = vi.hoisted(() => ({
  enabledShop: 'luly.myshopify.com',
  servable: true,
  freeAccess: false,
  template: null,
  variants: [],
  currencyCode: null,
  adminShops: [],
  reserveCalls: [],
  reserveError: null,
  released: [],
  normalised: [],
  renders: [],
  portraits: [],
  portraitFits: true,
  traced: [],
  placed: [],
  inFlight: 0,
  peak: 0,
  renderErrors: {},
  bitmapError: null,
  rimError: null,
  faceErrors: {},
  saved: null,
  saveError: null,
  design: null,
  markCalls: [],
  usage: [],
  objects: new Map(),
  closeUps: [],
  onModel: [],
}))

vi.mock('../app/db.server.js', () => ({ default: {} }))
vi.mock('../app/shopify.server.js', () => ({
  unauthenticated: {
    admin: async (shop) => {
      h.adminShops.push(shop)
      return {
        admin: {
          graphql: async (_query, { variables }) => ({
            json: async () => ({
              data: {
                product: variables.id === 'gid://shopify/Product/404' ? null : { variants: { nodes: h.variants } },
                ...(h.currencyCode ? { shop: { currencyCode: h.currencyCode } } : {}),
              },
            }),
          }),
        },
      }
    },
  },
}))
vi.mock('../app/billing.server.js', () => ({
  hasFreeAccess: () => h.freeAccess,
  getShopSubscription: async () => ({}),
  isServable: () => h.servable,
}))
vi.mock('../app/openAiUsage.server.js', () => ({
  recordOpenAiUsage: async (_db, row) => {
    if (h.usageError) throw h.usageError
    h.usage.push(row)
  },
}))
vi.mock('../app/engraveGate.server.js', async (importOriginal) => ({
  ...(await importOriginal()),
  engraveEnabled: (shop) => shop === h.enabledShop,
  reserveEngraveAttempt: async (_db, args) => {
    h.reserveCalls.push(args)
    if (h.reserveError) throw h.reserveError
    return Array.from({ length: args.count ?? 1 }, (_, i) => `att-${i + 1}`)
  },
  releaseEngraveAttempts: async (_db, ids) => {
    h.released.push(...ids)
  },
}))
vi.mock('../app/engraveTemplates.server.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getTemplate: async () => h.template,
}))
vi.mock('../app/engraveLineArt.server.js', () => ({
  normalisePhoto: async (bytes) => {
    h.normalised.push(bytes)
    return { bytes: Buffer.from('normalised'), width: 800, height: 800 }
  },
  renderLineArt: async ({ photo, kind, onUsage }) => {
    const n = h.renders.push({ photo, kind })
    // A refused/failed call throws at once, before it bills; a good one bills
    // after a short wait, so a sibling's failure lands while it is in flight.
    if (h.renderErrors[n]) throw h.renderErrors[n]
    h.inFlight++
    h.peak = Math.max(h.peak, h.inFlight)
    await new Promise((r) => setTimeout(r, 5))
    h.inFlight--
    await onUsage?.(h.renderUsage === undefined ? { input_tokens: 1 } : h.renderUsage, 'model-x')
    return Buffer.from(`lineart-${kind}-${n}`)
  },
  toBitmap: async (png) => {
    if (h.bitmapError) throw h.bitmapError
    return Buffer.from(`bitmap:${png}`)
  },
  portraitBitmap: async (png, area) => {
    if (h.bitmapError) throw h.bitmapError
    h.portraits.push(area)
    return h.portraitFits ? Buffer.from(`portrait:${png}`) : null
  },
  traceToPaths: async (bitmap) => {
    h.traced.push(String(bitmap))
    return { d: 'M0 0L1 0L1 1Z', viewBox: [0, 0, 10, 10] }
  },
}))
vi.mock('../app/engraveFace.server.js', () => ({
  layoutRim: async ({ rimText }) => {
    if (h.rimError) throw h.rimError
    return { d: `rim:${rimText}`, photoRadiusMm: 5 }
  },
  portraitArea: ({ template, rim }) => (template.shape === 'circle' ? { inner: 1, openBelow: 1, rim: rim?.d } : null),
  buildFaceArt: async ({ face, traced }) => {
    if (face.kind === 'photo') h.placed.push(traced?.fillsCircle)
    if (h.faceErrors[face.kind]) throw h.faceErrors[face.kind]
    if (face.kind === 'blank') return { designPaths: [], designD: '', layout: {} }
    if (face.kind === 'photo' && !traced) throw new Error('photo face built without traced art')
    const d = `D-${face.kind}-${face.text ?? face.photoKind}`
    return { designPaths: [d], designD: d, layout: {} }
  },
  faceSvg: ({ template, designPaths, mode }) => `<svg mode="${mode}" border="${template.border}">${designPaths.join('')}</svg>`,
}))
vi.mock('../app/engraveFiles.server.js', () => ({
  svgToPdf: async (svg) => Buffer.from(`pdf:${svg}`),
  twoFacePdf: async ({ frontSvg, backSvg }) => Buffer.from(`both:${frontSvg}|${backSvg}`),
}))
vi.mock('../app/engravePreview.server.js', () => ({
  renderCloseUp: async ({ photo, mark, svg }) => {
    h.closeUps.push({ photo: String(photo), mark, svg })
    return Buffer.from(`closeup:${svg}`)
  },
  renderOnModel: async ({ photo, ellipse, svg }) => {
    h.onModel.push({ photo: String(photo), ellipse, svg })
    return Buffer.from(`model:${svg}`)
  },
}))
vi.mock('../app/engraveStore.server.js', () => ({
  saveDesign: async (_db, args) => {
    h.saved = args
    if (h.saveError) throw h.saveError
    return { id: 'design-1', token: 'tok-123', code: 'LU-7K3Q9' }
  },
  presignDesignFile: async ({ shop, id, name }) => `https://s3.test/engrave/${shop}/${id}/${name}`,
  getDesignByToken: async (_db, token) => (h.design && token === h.design.token ? h.design : null),
  markInCart: async (_db, args) => {
    h.markCalls.push(args)
    return args.token === 'tok-123' && args.id === 'design-1'
  },
}))
vi.mock('../app/storage.server.js', () => ({
  MAX_PHOTO_BYTES: 10 * 1024 * 1024,
  getObjectBytes: async (key) => h.objects.get(key) ?? null,
}))

const route = await import('../app/routes/api.engrave.jsx')
const { action, loader, config } = route
const { FONT_STYLE_KEYS } = await import('../app/engraveText.server.js')

const SHOP = 'luly.myshopify.com'
const PRODUCT = 'gid://shopify/Product/123'
const VARIANT = 'gid://shopify/ProductVariant/1'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 1, 2, 3])
const tag = (code, extra = {}) => Object.assign(new Error('internal detail'), { code, ...extra })

const circle = (over = {}) => ({
  shop: SHOP,
  productId: PRODUCT,
  shape: 'circle',
  outerWmm: 25,
  outerHmm: 25,
  areaWmm: 22,
  areaHmm: 22,
  holeDmm: null,
  holeOffsetMm: null,
  border: 'ring',
  includeOutline: true,
  mirror: false,
  hairlineMm: 0.1,
  rimFontMm: 2.6,
  backOptionName: null,
  backEngravedValue: null,
  backBlankValue: null,
  modelPhotoRef: 'engrave/luly/templates/123/model.jpg',
  modelEllipse: { cx: 100, cy: 200, rx: 30, ry: 30, rot: 0 },
  closeupPhotoRef: 'engrave/luly/templates/123/closeup.jpg',
  closeupMark: { cx: 300, cy: 300, rx: 250, ry: 250, rot: 0 },
  enabled: true,
  ...over,
})

const BACK_OPTION = {
  backOptionName: 'Back',
  backEngravedValue: 'Engraved',
  backBlankValue: 'Blank',
}
const OPTION_VARIANTS = [
  { id: 'gid://shopify/ProductVariant/1', availableForSale: true, selectedOptions: [{ name: 'Back', value: 'Blank' }] },
  { id: 'gid://shopify/ProductVariant/2', availableForSale: true, selectedOptions: [{ name: 'Back', value: 'Engraved' }] },
]

const TEXT_FRONT = { kind: 'text', text: 'Layla', style: 'naskh' }
const BLANK = { kind: 'blank' }
const PHOTO_PERSON = { kind: 'photo', photoKind: 'person' }
const PHOTO_LOGO = { kind: 'photo', photoKind: 'logo' }

function post(fields = {}, { photos = {}, url = 'https://app.test/api/engrave' } = {}) {
  const form = new FormData()
  const all = {
    step: 'preview',
    shop: SHOP,
    productId: PRODUCT,
    variantId: VARIANT,
    front: JSON.stringify(TEXT_FRONT),
    back: JSON.stringify(BLANK),
    ...fields,
  }
  for (const [k, v] of Object.entries(all)) {
    if (v === null || v === undefined) continue
    form.append(k, typeof v === 'string' ? v : JSON.stringify(v))
  }
  for (const [k, bytes] of Object.entries(photos)) {
    form.append(k, new Blob([bytes], { type: 'image/jpeg' }), `${k}.jpg`)
  }
  return action({ request: new Request(url, { method: 'POST', body: form }) })
}

const cart = (fields = {}) =>
  post({ step: 'cart', front: null, back: null, productId: null, designId: 'design-1', token: 'tok-123', ...fields })

const get = (params = { shop: SHOP, productId: PRODUCT }) =>
  loader({ request: new Request(`https://app.test/api/engrave?${new URLSearchParams(params)}`) })

beforeEach(() => {
  Object.assign(h, {
    servable: true,
    freeAccess: false,
    template: circle(),
    variants: [{ id: VARIANT, availableForSale: true, selectedOptions: [{ name: 'Title', value: 'Default Title' }] }],
    currencyCode: null,
    adminShops: [],
    reserveCalls: [],
    reserveError: null,
    released: [],
    normalised: [],
    renders: [],
    portraits: [],
    portraitFits: true,
    traced: [],
    placed: [],
    inFlight: 0,
    peak: 0,
    renderErrors: {},
    bitmapError: null,
    rimError: null,
    faceErrors: {},
    saved: null,
    saveError: null,
    design: { id: 'design-1', shop: SHOP, token: 'tok-123', variantId: 'gid://shopify/ProductVariant/2', status: 'preview' },
    markCalls: [],
    usage: [],
    renderUsage: undefined,
    usageError: null,
    objects: new Map([
      ['engrave/luly/templates/123/model.jpg', Buffer.from('MODELPHOTO')],
      ['engrave/luly/templates/123/closeup.jpg', Buffer.from('CLOSEUPPHOTO')],
    ]),
    closeUps: [],
    onModel: [],
  })
})

describe('config', () => {
  it('allows two minutes for the AI renders (Ruling R3)', () => {
    expect(config).toEqual({ maxDuration: 120 })
  })
})

describe('POST /api/engrave step=preview: gates', () => {
  it('is off (403 NOT_ENABLED) for shops not in ENGRAVE_SHOPS, before any work', async () => {
    const res = await post({ shop: 'other.myshopify.com' })
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('NOT_ENABLED')
    expect(h.adminShops).toEqual([])
    expect(h.reserveCalls).toEqual([])
  })

  it('needs a servable subscription (403) unless the shop is comped', async () => {
    h.servable = false
    const res = await post()
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('NOT_ENABLED')
    expect(h.reserveCalls).toEqual([])
    h.freeAccess = true
    expect((await post()).status).toBe(200)
  })

  it('answers 404 NOT_SET_UP for a disabled or missing template', async () => {
    h.template = circle({ enabled: false })
    let res = await post()
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('NOT_SET_UP')
    h.template = null
    res = await post()
    expect(res.status).toBe(404)
    expect(h.reserveCalls).toEqual([])
  })

  it('answers 404 NOT_SET_UP for an enabled template whose new photo is not marked yet', async () => {
    // replaceTemplatePhoto leaves { photoW, photoH } until the merchant marks the new photo
    h.template = circle({ closeupMark: { photoW: 800, photoH: 600 } })
    const res = await post()
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('NOT_SET_UP')
    expect(h.reserveCalls).toEqual([])
    h.template = circle({ modelEllipse: { photoW: 800, photoH: 600 } })
    expect((await get()).status).toBe(404)
  })

  it.each([
    [{ shop: 'not a shop' }],
    [{ productId: '123' }],
    [{ variantId: 'gid://shopify/Product/1' }],
    [{ step: 'other' }],
    [{ step: null }],
  ])('rejects a malformed request %j with 400', async (over) => {
    expect((await post(over)).status).toBe(400)
  })

  it('sends CORS headers and no-store on answers', async () => {
    const res = await post()
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const denied = await post({ shop: 'other.myshopify.com' })
    expect(denied.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('answers a CORS preflight', async () => {
    const res = await action({ request: new Request('https://app.test/api/engrave', { method: 'OPTIONS' }) })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-methods')).toContain('POST')
  })
})

describe('POST /api/engrave step=preview: design validation', () => {
  it.each([
    ['malformed JSON', { front: '{nope' }],
    ['a blank front', { front: BLANK }],
    ['an unknown kind', { front: { kind: 'emoji' } }],
    ['an unknown style', { front: { ...TEXT_FRONT, style: 'comic' } }],
    ['a name over 60 characters', { front: { ...TEXT_FRONT, text: 'x'.repeat(61) } }],
    ['a date over 20 characters', { front: { ...TEXT_FRONT, dateLine: '1'.repeat(21) } }],
    ['a rim over 80 characters', { front: { ...PHOTO_PERSON, rimText: 'r'.repeat(81) } }],
    ['a bad photoKind', { front: { kind: 'photo', photoKind: 'pet' } }],
    ['a photo face without its photo', { front: PHOTO_PERSON }],
    ['a missing back', { back: null }],
  ])('rejects %s with 400 BAD_DESIGN, before reserving', async (_label, over) => {
    const photos = _label === 'a rim over 80 characters' ? { frontPhoto: JPEG } : {}
    const res = await post(over, { photos })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('BAD_DESIGN')
    expect(h.reserveCalls).toEqual([])
  })

  it('rejects empty text with 422 TEXT_EMPTY', async () => {
    const res = await post({ front: { ...TEXT_FRONT, text: '   ' } })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('TEXT_EMPTY')
    expect(h.reserveCalls).toEqual([])
  })

  it.each([
    ['name', { front: { ...TEXT_FRONT, text: 'Layla (2)' } }, {}],
    ['date', { front: { ...TEXT_FRONT, dateLine: '[2026]' } }, {}],
    ['rim', { front: { ...PHOTO_PERSON, rimText: 'Mum {forever}' } }, { frontPhoto: JPEG }],
  ])('rejects brackets in the %s with 422 UNSUPPORTED_CHAR (Ruling R7)', async (_l, over, photos) => {
    const res = await post(over, { photos })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('UNSUPPORTED_CHAR')
    expect(h.reserveCalls).toEqual([])
    expect(h.renders).toEqual([])
  })

  it('rejects a frontPhoto of 11 MB with 413 PHOTO_TOO_BIG before decoding it', async () => {
    const big = new Uint8Array(11 * 1024 * 1024)
    big.set(JPEG)
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: big } })
    expect(res.status).toBe(413)
    expect((await res.json()).code).toBe('PHOTO_TOO_BIG')
    expect(h.normalised).toEqual([])
    expect(h.reserveCalls).toEqual([])
  })

  it('refuses a body over two photos unread with 413 PHOTO_TOO_BIG', async () => {
    const request = new Request('https://app.test/api/engrave', {
      method: 'POST',
      body: 'x',
      headers: { 'content-length': String(30 * 1024 * 1024) },
    })
    const res = await action({ request })
    expect(res.status).toBe(413)
    expect((await res.json()).code).toBe('PHOTO_TOO_BIG')
  })

  it('rejects a photo that is not an image with 400 BAD_PHOTO', async () => {
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: new TextEncoder().encode('<svg onload=x>') } })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('BAD_PHOTO')
    expect(h.reserveCalls).toEqual([])
  })
})

describe('POST /api/engrave step=preview: text designs', () => {
  it('text front + blank back: no OpenAI, one text attempt, code and three previews', async () => {
    const res = await post()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(h.renders).toEqual([])
    expect(h.reserveCalls).toHaveLength(1)
    expect(h.reserveCalls[0]).toMatchObject({ shop: SHOP, kind: 'text', count: 1 })
    expect(h.reserveCalls[0].clientKey).toMatch(/^[0-9a-f]{32}$/)
    expect(body).toEqual({
      designId: 'design-1',
      token: 'tok-123',
      code: 'LU-7K3Q9',
      variantId: VARIANT,
      previews: {
        model: `https://s3.test/engrave/${SHOP}/design-1/preview-model.jpg`,
        front: `https://s3.test/engrave/${SHOP}/design-1/preview-front.jpg`,
        back: `https://s3.test/engrave/${SHOP}/design-1/preview-back.jpg`,
      },
    })
    const names = Object.keys(h.saved.files).sort()
    expect(names).toEqual(
      ['both.pdf', 'front.pdf', 'front.svg', 'preview-back.jpg', 'preview-front.jpg', 'preview-model.jpg'].sort(),
    )
    expect(h.saved).toMatchObject({ shop: SHOP, productId: PRODUCT, variantId: VARIANT, front: TEXT_FRONT, back: BLANK })
    expect(h.saved.files['front.svg'].contentType).toBe('image/svg+xml')
    expect(h.saved.files['front.pdf'].contentType).toBe('application/pdf')
    expect(h.saved.files['preview-model.jpg'].contentType).toBe('image/jpeg')
    expect(h.released).toEqual([])
  })

  it('renders the front on the model photo and both close-ups; a blank back shows no border', async () => {
    await post()
    expect(h.onModel).toEqual([
      { photo: 'MODELPHOTO', ellipse: circle().modelEllipse, svg: '<svg mode="preview" border="ring">D-text-Layla</svg>' },
    ])
    expect(h.closeUps).toEqual([
      { photo: 'CLOSEUPPHOTO', mark: circle().closeupMark, svg: '<svg mode="preview" border="ring">D-text-Layla</svg>' },
      { photo: 'CLOSEUPPHOTO', mark: circle().closeupMark, svg: '<svg mode="preview" border="none"></svg>' },
    ])
    expect(String(h.saved.files['both.pdf'].bytes)).toBe(
      'both:<svg mode="file" border="ring">D-text-Layla</svg>|<svg mode="file" border="none"></svg>',
    )
  })

  it('text on both faces: svg + pdf per face', async () => {
    h.template = circle(BACK_OPTION)
    h.variants = OPTION_VARIANTS
    const res = await post({ back: { kind: 'text', text: '2026', style: 'latin' } })
    expect(res.status).toBe(200)
    expect((await res.json()).variantId).toBe('gid://shopify/ProductVariant/2')
    expect(h.saved.variantId).toBe('gid://shopify/ProductVariant/2') // server-picked, not the page's
    expect(Object.keys(h.saved.files)).toEqual(expect.arrayContaining(['front.svg', 'front.pdf', 'back.svg', 'back.pdf', 'both.pdf']))
    expect(h.reserveCalls[0]).toMatchObject({ kind: 'text', count: 1 })
  })

  it.each([
    ['TEXT_TOO_LONG', 422],
    ['UNSUPPORTED_CHAR', 422],
    ['TEXT_EMPTY', 422],
  ])('maps %s from the layout to %i', async (code, status) => {
    h.faceErrors.text = tag(code)
    const res = await post()
    expect(res.status).toBe(status)
    const body = await res.json()
    expect(body.code).toBe(code)
    expect(JSON.stringify(body)).not.toContain('internal detail')
    expect(h.saved).toBe(null)
  })
})

describe('POST /api/engrave step=preview: photo designs', () => {
  const twoPhotos = () =>
    post({ front: PHOTO_PERSON, back: { ...PHOTO_LOGO } }, { photos: { frontPhoto: JPEG, backPhoto: JPEG } })

  beforeEach(() => {
    h.template = circle(BACK_OPTION)
    h.variants = OPTION_VARIANTS
  })

  it("records each original upload's type on its face, for the workshop's download name", async () => {
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const res = await post({ front: PHOTO_PERSON, back: { ...PHOTO_LOGO } }, { photos: { frontPhoto: JPEG, backPhoto: PNG } })
    expect(res.status).toBe(200)
    expect(h.saved.front).toMatchObject({ kind: 'photo', photoType: 'image/jpeg' })
    expect(h.saved.back).toMatchObject({ kind: 'photo', photoType: 'image/png' })
    expect(h.saved.files['back.orig'].contentType).toBe('image/png')
  })

  it('photo front + photo back: two line-art renders under one count-2 reservation', async () => {
    const res = await twoPhotos()
    expect(res.status).toBe(200)
    expect(h.reserveCalls).toHaveLength(1)
    expect(h.reserveCalls[0]).toMatchObject({ shop: SHOP, kind: 'ai', count: 2 })
    expect(h.renders.map((r) => r.kind).sort()).toEqual(['logo', 'person'])
    expect(h.renders.every((r) => String(r.photo) === 'normalised')).toBe(true)
    expect(h.usage).toHaveLength(2)
    expect(h.usage.every((u) => u.feature === 'engrave' && u.shop === SHOP && u.model === 'model-x')).toBe(true)
    expect(h.usage.map((u) => u.ref).sort()).toEqual(['engrave:att-1', 'engrave:att-2'])
    expect(Object.keys(h.saved.files).sort()).toEqual(
      [
        'back.lineart.png',
        'back.orig',
        'back.pdf',
        'back.svg',
        'both.pdf',
        'front.lineart.png',
        'front.orig',
        'front.pdf',
        'front.svg',
        'preview-back.jpg',
        'preview-front.jpg',
        'preview-model.jpg',
      ].sort(),
    )
    expect(h.saved.files['front.orig'].contentType).toBe('image/jpeg')
    expect(Buffer.from(h.saved.files['front.orig'].bytes).equals(Buffer.from(JPEG))).toBe(true)
    expect(h.saved.files['front.lineart.png'].contentType).toBe('image/png')
    expect(h.released).toEqual([])
  })

  it('renders both faces in parallel', async () => {
    expect((await twoPhotos()).status).toBe(200)
    expect(h.peak).toBe(2)
  })

  it('second render throws: 502 AI_FAILED, only the unbilled side is given back (Ruling R8)', async () => {
    h.renderErrors[2] = tag('AI_FAILED')
    const res = await twoPhotos()
    expect(res.status).toBe(502)
    expect((await res.json()).code).toBe('AI_FAILED')
    // The front was still rendering when the back failed: the route waited for
    // it, so its usage row was written and its (billed) attempt stays counted.
    expect(h.usage.map((u) => u.ref)).toEqual(['engrave:att-1'])
    expect(h.released).toEqual(['att-2'])
    expect(h.saved).toBe(null)
  })

  it('lays a portrait out to fill a round piece, around its rim text, and fits a logo whole', async () => {
    const front = { ...PHOTO_PERSON, rimText: 'Mum' }
    await post({ front, back: { ...PHOTO_LOGO } }, { photos: { frontPhoto: JPEG, backPhoto: JPEG } })
    expect(h.portraits).toEqual([{ inner: 1, openBelow: 1, rim: 'rim:Mum' }])
    expect(h.traced.map((t) => t.split(':')[0]).sort()).toEqual(['bitmap', 'portrait'])
    expect(h.placed).toEqual([true, false])
  })

  it('fits a portrait whole when it cannot fill the circle, and on pieces that are not round', async () => {
    h.portraitFits = false
    await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(h.placed).toEqual([false])
    h.portraitFits = true
    h.portraits = []
    h.template = { ...h.template, shape: 'bar' }
    await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(h.portraits).toEqual([])
    expect(h.placed).toEqual([false, false])
    expect(h.traced.every((t) => t.startsWith('bitmap:'))).toBe(true)
  })

  it('a refused photo cannot launder the other side: repeated tries stay counted', async () => {
    h.renderErrors[2] = tag('PHOTO_REFUSED')
    expect((await twoPhotos()).status).toBe(422)
    expect(h.released).toEqual(['att-2'])
    expect(h.released).not.toContain('att-1')
  })

  it('maps a refused photo to 422 PHOTO_REFUSED and gives the attempt back', async () => {
    h.renderErrors[1] = tag('PHOTO_REFUSED')
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('PHOTO_REFUSED')
    expect(h.released).toEqual(['att-1'])
  })

  it('maps a drawing-free line art to 422 EMPTY_LINE_ART; the render billed, so the attempt stays counted', async () => {
    h.bitmapError = tag('EMPTY_LINE_ART')
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('EMPTY_LINE_ART')
    expect(h.usage).toHaveLength(1)
    expect(h.released).toEqual([])
  })

  it('a render that returned without usage still counts as billed (Ruling R8), and records no usage row', async () => {
    h.renderUsage = null
    h.bitmapError = tag('EMPTY_LINE_ART')
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(422)
    expect(h.usage).toEqual([])
    expect(h.released).toEqual([])
  })

  it('a failure to record usage is logged and does not fail the paid render', async () => {
    h.usageError = new Error('usage table down')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(200)
    expect(h.released).toEqual([])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('usage'), expect.anything(), expect.anything())
    log.mockRestore()
  })

  it('checks the rim text before paying for AI (RIM_TOO_LONG 422 with maxChars)', async () => {
    h.rimError = tag('RIM_TOO_LONG', { maxChars: 24 })
    const res = await post({ front: { ...PHOTO_PERSON, rimText: 'A very long rim text' } }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'RIM_TOO_LONG', maxChars: 24 })
    expect(h.renders).toEqual([])
    expect(h.released).toEqual(['att-1'])
  })

  it('maps RIM_NOT_SUPPORTED to 422 without AI', async () => {
    h.rimError = tag('RIM_NOT_SUPPORTED')
    const res = await post({ front: { ...PHOTO_PERSON, rimText: 'Mum' } }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('RIM_NOT_SUPPORTED')
    expect(h.renders).toEqual([])
  })

  it('checks a text back before paying for the photo front', async () => {
    h.faceErrors.text = tag('TEXT_TOO_LONG')
    const res = await post(
      { front: PHOTO_PERSON, back: { kind: 'text', text: 'Too long to fit', style: 'latin' } },
      { photos: { frontPhoto: JPEG } },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('TEXT_TOO_LONG')
    expect(h.renders).toEqual([])
    expect(h.released).toEqual(['att-1'])
  })

  it.each([
    ['LIMIT_CLIENT', 429],
    ['LIMIT_SHOP', 429],
  ])('maps %s to %i without calling OpenAI', async (code, status) => {
    h.reserveError = tag(code)
    const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
    expect(res.status).toBe(status)
    expect((await res.json()).code).toBe(code)
    expect(h.renders).toEqual([])
  })

  it.each(['HOLE_COLLISION', 'BAD_TEMPLATE', 'BAD_MARK'])(
    'reports %s (merchant setup) as a 500 server error logged with the product id',
    async (code) => {
      h.faceErrors.photo = tag(code)
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const res = await post({ front: PHOTO_PERSON }, { photos: { frontPhoto: JPEG } })
        expect(res.status).toBe(500)
        const body = await res.json()
        expect(body.code).toBe('SETUP_ERROR')
        expect(JSON.stringify(body)).not.toContain('internal detail')
        expect(spy.mock.calls.some((args) => args.join(' ').includes(PRODUCT) && args.join(' ').includes(code))).toBe(true)
        expect(h.released).toEqual([]) // after the paid render: stays counted
      } finally {
        spy.mockRestore()
      }
    },
  )

  it('fails closed to 500 for an uncoded error, without leaking it', async () => {
    h.saveError = new Error('raw failure')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await post()
      expect(res.status).toBe(500)
      expect(JSON.stringify(await res.json())).not.toContain('raw failure')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('POST /api/engrave step=preview: back option and variant', () => {
  it('409 BACK_UNAVAILABLE for an engraved back on a product without the option, before AI', async () => {
    h.template = circle() // no backOptionName
    const res = await post(
      { front: PHOTO_PERSON, back: { kind: 'text', text: 'Back', style: 'latin' } },
      { photos: { frontPhoto: JPEG } },
    )
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('BACK_UNAVAILABLE')
    expect(h.reserveCalls).toEqual([])
    expect(h.renders).toEqual([])
  })

  it('409 BACK_UNAVAILABLE when the engraved-back variant is sold out', async () => {
    h.template = circle(BACK_OPTION)
    h.variants = [OPTION_VARIANTS[0], { ...OPTION_VARIANTS[1], availableForSale: false }]
    const res = await post({ back: { kind: 'text', text: 'Back', style: 'latin' } })
    expect(res.status).toBe(409)
    expect(h.reserveCalls).toEqual([])
  })

  it('answers the price of the variant it picked, for the Add to cart button', async () => {
    h.template = circle(BACK_OPTION)
    h.currencyCode = 'EGP'
    h.variants = [
      { ...OPTION_VARIANTS[0], price: '490.00' },
      { ...OPTION_VARIANTS[1], price: '590.00' },
    ]
    const res = await post({ back: { kind: 'text', text: 'Back', style: 'latin' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.variantId).toBe('gid://shopify/ProductVariant/2')
    expect(body.price).toEqual({ amount: '590.00', currencyCode: 'EGP' })
  })

  it('leaves the price out when Shopify gives no amount or currency', async () => {
    h.template = circle(BACK_OPTION)
    h.variants = OPTION_VARIANTS
    const body = await (await post()).json()
    expect(body).not.toHaveProperty('price')
  })

  it('moves a blank back to the blank variant', async () => {
    h.template = circle(BACK_OPTION)
    h.variants = OPTION_VARIANTS
    const res = await post({ variantId: 'gid://shopify/ProductVariant/2' })
    expect((await res.json()).variantId).toBe('gid://shopify/ProductVariant/1')
  })

  it('refuses a variant that is not on the product', async () => {
    const res = await post({ variantId: 'gid://shopify/ProductVariant/999' })
    expect(res.status).toBe(400)
    expect(h.reserveCalls).toEqual([])
  })

  it('answers 404 NOT_SET_UP when the product is gone from the shop', async () => {
    const res = await post({ productId: 'gid://shopify/Product/404' })
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('NOT_SET_UP')
  })
})

describe('POST /api/engrave step=cart', () => {
  it('404 for a wrong token, a wrong design id or another shop\'s design', async () => {
    expect((await cart({ token: 'wrong', variantId: 'gid://shopify/ProductVariant/2' })).status).toBe(404)
    expect((await cart({ designId: 'design-2', variantId: 'gid://shopify/ProductVariant/2' })).status).toBe(404)
    h.design = { ...h.design, shop: 'someone-else.myshopify.com' }
    expect((await cart({ variantId: 'gid://shopify/ProductVariant/2' })).status).toBe(404)
    expect(h.markCalls).toEqual([])
  })

  it('409 VARIANT_MISMATCH when the cart variant is not the one picked at preview (Ruling R9)', async () => {
    const res = await cart({ variantId: 'gid://shopify/ProductVariant/1' })
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('VARIANT_MISMATCH')
    expect(h.markCalls).toEqual([])
  })

  it('200 { ok: true } for the right token, recording the variant', async () => {
    const res = await cart({ variantId: 'gid://shopify/ProductVariant/2' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(h.markCalls).toEqual([
      expect.objectContaining({ shop: SHOP, id: 'design-1', token: 'tok-123', variantId: 'gid://shopify/ProductVariant/2' }),
    ])
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('403 for shops not in ENGRAVE_SHOPS', async () => {
    const res = await cart({ shop: 'other.myshopify.com', variantId: VARIANT })
    expect(res.status).toBe(403)
    expect(h.markCalls).toEqual([])
  })

  it('400 for a malformed variant id', async () => {
    expect((await cart({ variantId: 'nope' })).status).toBe(400)
    expect(h.markCalls).toEqual([])
  })
})

describe('GET /api/engrave', () => {
  it('describes a circle template: rim text allowed', async () => {
    h.template = circle(BACK_OPTION)
    const res = await get()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ shape: 'circle', hasBackOption: true, rimText: true, styles: FONT_STYLE_KEYS })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('describes a bar template: no rim text, no back option', async () => {
    h.template = circle({ shape: 'bar', outerWmm: 40, outerHmm: 10, areaWmm: 36, areaHmm: 8 })
    expect(await (await get()).json()).toEqual({ shape: 'bar', hasBackOption: false, rimText: false, styles: FONT_STYLE_KEYS })
  })

  it('404 NOT_SET_UP for a disabled or missing template', async () => {
    h.template = circle({ enabled: false })
    let res = await get()
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('NOT_SET_UP')
    h.template = null
    expect((await get()).status).toBe(404)
  })

  it('403 NOT_ENABLED for other shops and for shops without a servable plan', async () => {
    expect((await get({ shop: 'other.myshopify.com', productId: PRODUCT })).status).toBe(403)
    h.servable = false
    expect((await get()).status).toBe(403)
  })

  it('400 for a malformed query', async () => {
    expect((await get({ shop: SHOP, productId: '1' })).status).toBe(400)
  })
})

describe('getTemplate', () => {
  it('looks the template up by shop and product', async () => {
    const { getTemplate } = await vi.importActual('../app/engraveTemplates.server.js')
    const calls = []
    const db = { engraveTemplate: { findUnique: async (q) => (calls.push(q), q.where.shop_productId.productId === PRODUCT ? { id: 't' } : null) } }
    expect(await getTemplate(db, SHOP, PRODUCT)).toEqual({ id: 't' })
    expect(calls[0]).toEqual({ where: { shop_productId: { shop: SHOP, productId: PRODUCT } } })
    expect(await getTemplate(db, SHOP, 'gid://shopify/Product/9')).toBe(null)
    expect(await getTemplate(db, '', PRODUCT)).toBe(null)
  })
})
