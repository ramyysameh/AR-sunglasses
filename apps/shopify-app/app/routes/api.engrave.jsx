import { Buffer } from 'node:buffer'
import { z } from 'zod'
import db from '../db.server'
import { unauthenticated } from '../shopify.server'
import { getShopSubscription, isServable, hasFreeAccess } from '../billing.server'
import { clientKeyFor, sniffImageType } from '../photoTryon.server'
import { recordOpenAiUsage } from '../openAiUsage.server'
import { tagged } from '../errors.server'
import { engraveEnabled, reserveEngraveAttempt, releaseEngraveAttempts } from '../engraveGate.server'
import { FONT_STYLE_KEYS } from '../engraveText.server'
import { normalisePhoto, portraitBitmap, renderLineArt, toBitmap, traceToPaths } from '../engraveLineArt.server'
import { buildFaceArt, faceSvg, layoutRim, portraitArea } from '../engraveFace.server'
import { svgToPdf, twoFacePdf } from '../engraveFiles.server'
import { renderCloseUp, renderOnModel } from '../engravePreview.server'
import { pickVariant } from '../engraveVariant.server'
import { saveDesign, presignDesignFile, markInCart, getDesignByToken } from '../engraveStore.server'
import { getTemplate, isSetupComplete } from '../engraveTemplates.server'
import { MAX_PHOTO_BYTES, getObjectBytes } from '../storage.server'

// Public storefront API for custom engraving. The designer page
// (public/engrave/index.html) runs in an iframe served by this app, so its
// preview calls are same-origin; the cart helper (public/engrave/engrave-cart.js)
// runs on the merchant's storefront and makes the step=cart call cross-origin,
// so every answer carries `Access-Control-Allow-Origin: *` (no cookies or
// credentials are involved). Shoppers aren't logged in to anything: the guards
// are the shop allowlist (ENGRAVE_SHOPS), the shop's subscription, the
// product's template being switched on, and the daily attempt limits.
//
// step=preview order: validate -> gate/billing -> template -> variant (so
// BACK_UNAVAILABLE costs nothing) -> reserve attempts -> cheap checks (text
// layout, rim fit, photo decode, template photos) -> AI line art in parallel ->
// faces -> files -> previews -> save. A released attempt counts against no
// cap, so only attempts nothing was paid for are given back: all of them when a
// check fails before the AI step, and in the AI step only the photo faces whose
// render never billed (Ruling R8: a billed render stays counted whatever fails
// after it, or one good photo + one refused photo would loop paid renders for
// free). Text-only attempts are never given back: they only bound CPU work and
// the daily cap is generous.
//
// The variant picked here is saved on the design; step=cart refuses any other
// (Ruling R9), so an engraved back can't be ordered at the blank price.

export const config = { maxDuration: 120 }

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/
const PRODUCT_GID = /^gid:\/\/shopify\/Product\/\d+$/
const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/\d+$/
const SIDES = ['front', 'back']
// Two photos at the cap plus the text fields: anything larger is refused unread.
const MAX_BODY_BYTES = 2 * MAX_PHOTO_BYTES + 256 * 1024
const PREVIEW_URL_SECONDS = 3600

const HEADERS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

const STATUS = {
  BAD_REQUEST: 400,
  BAD_DESIGN: 400,
  BAD_PHOTO: 400,
  PHOTO_TOO_BIG: 413,
  VARIANT_NOT_FOUND: 400,
  NOT_ENABLED: 403,
  NOT_SET_UP: 404,
  NOT_FOUND: 404,
  BACK_UNAVAILABLE: 409,
  VARIANT_MISMATCH: 409,
  PHOTO_REFUSED: 422,
  EMPTY_LINE_ART: 422,
  TEXT_EMPTY: 422,
  TEXT_TOO_LONG: 422,
  UNSUPPORTED_CHAR: 422,
  RIM_TOO_LONG: 422,
  RIM_NOT_SUPPORTED: 422,
  LIMIT_CLIENT: 429,
  LIMIT_SHOP: 429,
  SETUP_ERROR: 500,
  SERVER_ERROR: 500,
  AI_FAILED: 502,
  UNAVAILABLE: 503,
}

// English fallbacks; the designer page shows its own localised text by code.
const MESSAGES = {
  BAD_REQUEST: 'Something went wrong. Reload the page and try again.',
  BAD_DESIGN: 'Something went wrong with your design. Reload the page and try again.',
  BAD_PHOTO: 'Use a JPG, PNG or WebP photo under 10 MB.',
  PHOTO_TOO_BIG: 'This photo is too large. Use a photo under 10 MB.',
  VARIANT_NOT_FOUND: 'This option is no longer available. Reload the page and try again.',
  NOT_ENABLED: 'Custom engraving is not available for this store.',
  NOT_SET_UP: 'Custom engraving is not available for this product.',
  NOT_FOUND: "We couldn't find your design. Make it again to add it to your cart.",
  BACK_UNAVAILABLE: 'Engraving on the back is not available for this product right now.',
  VARIANT_MISMATCH: 'Your choices changed since the preview. Make the design again to add it to your cart.',
  PHOTO_REFUSED: "This photo couldn't be used. Try a different photo.",
  EMPTY_LINE_ART: "We couldn't make a drawing from this photo. Try a different photo.",
  TEXT_EMPTY: 'Type the text to engrave.',
  TEXT_TOO_LONG: "This text doesn't fit. Make it shorter.",
  UNSUPPORTED_CHAR: "Some characters can't be engraved. Remove them and try again.",
  RIM_TOO_LONG: "The text around the photo doesn't fit. Make it shorter.",
  RIM_NOT_SUPPORTED: 'Text around the photo is only available on round pieces.',
  LIMIT_CLIENT: "You've reached today's limit of design previews. Try again tomorrow.",
  LIMIT_SHOP: 'Design previews are busy right now. Try again later.',
  SETUP_ERROR: "Custom engraving isn't working for this product right now. Please contact the store.",
  SERVER_ERROR: 'Something went wrong. Try again.',
  AI_FAILED: "We couldn't create your design. Try again in a moment.",
  UNAVAILABLE: 'Something went wrong. Try again in a moment.',
}

// Thrown by the engraving modules when the merchant's template, photos or
// marks are wrong: not the shopper's fault, so logged and reported as one
// server error.
const SETUP_CODES = new Set(['HOLE_COLLISION', 'BAD_TEMPLATE', 'BAD_MARK', 'BAD_ELLIPSE', 'BAD_SVG'])

const json = (body, status = 200) => Response.json(body, { status, headers: HEADERS })

const fail = (code, status = STATUS[code] ?? 500, extra = {}) =>
  json({ code, error: MESSAGES[code] ?? MESSAGES.SERVER_ERROR, ...extra }, status)

/* --------------------------------------------------------------- design */

const STYLE = z.enum(FONT_STYLE_KEYS)
// Text may hold line breaks (two-line names); the other fields are one line.
const noControls = (newline) => (s) => !(newline ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(s)

const TextFace = z.object({
  kind: z.literal('text'),
  text: z.string().max(60).refine(noControls(true)),
  style: STYLE,
  dateLine: z.string().max(20).refine(noControls(false)).optional(),
})
const PhotoFace = z.object({
  kind: z.literal('photo'),
  photoKind: z.enum(['person', 'logo']),
  rimText: z.string().max(80).refine(noControls(false)).optional(),
  rimStyle: STYLE.optional(),
})
const BlankFace = z.object({ kind: z.literal('blank') })
const FACE = {
  front: z.discriminatedUnion('kind', [TextFace, PhotoFace]),
  back: z.discriminatedUnion('kind', [TextFace, PhotoFace, BlankFace]),
}

// Ruling R7: bidi bracket pairing is not implemented, so brackets could come
// out mirrored next to Arabic. Refused rather than engraved wrong.
const BRACKETS = /[()[\]{}]/

/** Parsed, trimmed face (no empty optional fields), or a { code } refusal. */
function parseFace(side, raw) {
  let value
  try {
    value = JSON.parse(String(raw ?? ''))
  } catch {
    return { code: 'BAD_DESIGN' }
  }
  const parsed = FACE[side].safeParse(value)
  if (!parsed.success) return { code: 'BAD_DESIGN' }
  const f = parsed.data
  let face
  if (f.kind === 'text') {
    const text = f.text.split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
    if (!text) return { code: 'TEXT_EMPTY' }
    const dateLine = f.dateLine?.trim()
    face = { kind: 'text', text, style: f.style, ...(dateLine ? { dateLine } : {}) }
  } else if (f.kind === 'photo') {
    const rimText = f.rimText?.trim()
    face = { kind: 'photo', photoKind: f.photoKind, ...(rimText ? { rimText, ...(f.rimStyle ? { rimStyle: f.rimStyle } : {}) } : {}) }
  } else {
    face = { kind: 'blank' }
  }
  if ([face.text, face.dateLine, face.rimText].some((s) => s && BRACKETS.test(s))) return { code: 'UNSUPPORTED_CHAR' }
  return { face }
}

/** The uploaded photo for a photo face: size-checked before reading, type-sniffed after. */
async function readPhoto(file) {
  if (!file || typeof file.arrayBuffer !== 'function') return { code: 'BAD_DESIGN' }
  if (file.size > MAX_PHOTO_BYTES) return { code: 'PHOTO_TOO_BIG' }
  const bytes = Buffer.from(await file.arrayBuffer())
  const type = sniffImageType(bytes)
  if (!type) return { code: 'BAD_PHOTO' }
  return { photo: { bytes, type } }
}

/* ------------------------------------------------------------- helpers */

async function servable(shop) {
  if (hasFreeAccess(shop)) return true
  return isServable(await getShopSubscription(db, shop), new Date())
}

// Switched on AND complete by the same rule the merchant's "turn on" uses: a
// photo replaced while on leaves an unplaced mark, which must not be served.
const setUp = (t) => Boolean(t?.enabled && isSetupComplete(t))

// price and the shop currency only label the designer page's "Add to cart"
// button (the iframe can't read the theme's price); Shopify sets the real price
// when the line is added.
const VARIANTS_QUERY = `#graphql
  query EngraveVariants($id: ID!) {
    shop { currencyCode }
    product(id: $id) {
      variants(first: 100) { nodes { id price availableForSale selectedOptions { name value } } }
    }
  }`

/**
 * Variant to put in the cart, with its price when Shopify gives one;
 * throws NOT_SET_UP / VARIANT_NOT_FOUND / BACK_UNAVAILABLE.
 * @returns {Promise<{ variantId: string, price?: { amount: string, currencyCode: string } }>}
 */
async function chooseVariant({ shop, productId, currentVariantId, wantBackEngraved, template }) {
  let data
  try {
    const { admin } = await unauthenticated.admin(shop)
    const res = await admin.graphql(VARIANTS_QUERY, { variables: { id: productId } })
    data = (await res.json())?.data
  } catch (error) {
    throw Object.assign(tagged('UNAVAILABLE', `variant lookup failed: ${error?.message ?? error}`), { log: true })
  }
  const product = data?.product
  if (!product) throw tagged('NOT_SET_UP', `product ${productId} not found`)
  const variants = product.variants?.nodes ?? []
  if (!variants.some((v) => v.id === currentVariantId)) throw tagged('VARIANT_NOT_FOUND', 'variant is not on this product')
  const variantId = pickVariant({ variants, currentVariantId, wantBackEngraved, template })
  const amount = variants.find((v) => v.id === variantId)?.price
  const currencyCode = data?.shop?.currencyCode
  const price = amount != null && typeof currencyCode === 'string' ? { amount: String(amount), currencyCode } : undefined
  return { variantId, ...(price ? { price } : {}) }
}

function failFrom(error, { shop, productId }) {
  const code = error?.code
  if (SETUP_CODES.has(code) || code === 'SETUP_ERROR') {
    console.error('engrave: product setup problem', shop, productId, error?.detail ?? code, error?.message)
    return fail('SETUP_ERROR')
  }
  if (Object.hasOwn(STATUS, code) && code !== 'SERVER_ERROR') {
    if (STATUS[code] >= 500 || error?.log) console.error('engrave: preview failed', shop, productId, code, error?.message)
    const extra = {}
    if (code === 'RIM_TOO_LONG' && Number.isInteger(error.maxChars)) extra.maxChars = error.maxChars
    if (code === 'UNSUPPORTED_CHAR' && Array.isArray(error.chars)) extra.chars = error.chars.filter((c) => typeof c === 'string')
    return fail(code, STATUS[code], extra)
  }
  console.error('engrave: preview failed', shop, productId, error)
  return fail('SERVER_ERROR')
}

/** Any failure while drawing the previews is the template's (photos, marks), not the shopper's. */
async function asSetup(work) {
  try {
    return await work()
  } catch (error) {
    throw Object.assign(tagged('SETUP_ERROR', error?.message ?? String(error)), { detail: error?.code ?? 'uncoded' })
  }
}

/* --------------------------------------------------------------- loader */

/** GET ?shop&productId -> what the designer page may offer for this product. */
export const loader = async ({ request }) => {
  const params = new URL(request.url).searchParams
  const shop = String(params.get('shop') ?? '').toLowerCase()
  const productId = String(params.get('productId') ?? '')
  if (!SHOP_DOMAIN.test(shop) || !PRODUCT_GID.test(productId)) return fail('BAD_REQUEST')
  if (!engraveEnabled(shop)) return fail('NOT_ENABLED')
  let template
  try {
    if (!(await servable(shop))) return fail('NOT_ENABLED')
    template = await getTemplate(db, shop, productId)
  } catch (error) {
    console.error('engrave: config lookup failed', shop, productId, error)
    return fail('UNAVAILABLE')
  }
  if (!setUp(template)) return fail('NOT_SET_UP')
  return json({
    shape: template.shape,
    hasBackOption: Boolean(template.backOptionName),
    rimText: template.shape === 'circle',
    styles: FONT_STYLE_KEYS,
  })
}

/* --------------------------------------------------------------- action */

export const action = async ({ request }) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...HEADERS,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    })
  }
  if (request.method !== 'POST') return fail('BAD_REQUEST', 405)
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return fail('PHOTO_TOO_BIG')

  let form
  try {
    form = await request.formData()
  } catch {
    return fail('BAD_REQUEST')
  }
  const shop = String(form.get('shop') ?? '').toLowerCase()
  const step = form.get('step')
  if (!SHOP_DOMAIN.test(shop) || (step !== 'preview' && step !== 'cart')) return fail('BAD_REQUEST')
  if (!engraveEnabled(shop)) return fail('NOT_ENABLED')
  return step === 'cart' ? cartStep({ form, shop }) : previewStep({ request, form, shop })
}

/**
 * The shopper added the design to the cart: keep it for the order. Needs the
 * design's token, and the variant must be the one the preview picked.
 */
async function cartStep({ form, shop }) {
  const designId = String(form.get('designId') ?? '')
  const token = String(form.get('token') ?? '')
  const variantId = String(form.get('variantId') ?? '')
  if (!designId || designId.length > 64 || !token || token.length > 128 || !VARIANT_GID.test(variantId)) {
    return fail('BAD_REQUEST')
  }
  let ok
  try {
    const design = await getDesignByToken(db, token)
    if (!design || design.id !== designId || design.shop !== shop) return fail('NOT_FOUND')
    if (design.variantId !== variantId) return fail('VARIANT_MISMATCH')
    ok = await markInCart(db, { shop, id: designId, token, variantId: design.variantId })
  } catch (error) {
    console.error('engrave: cart step failed', shop, error)
    return fail('UNAVAILABLE')
  }
  return ok ? json({ ok: true }) : fail('NOT_FOUND')
}

async function previewStep({ request, form, shop }) {
  const productId = String(form.get('productId') ?? '')
  const currentVariantId = String(form.get('variantId') ?? '')
  if (!PRODUCT_GID.test(productId) || !VARIANT_GID.test(currentVariantId)) return fail('BAD_REQUEST')
  const ctx = { shop, productId }

  // 1. The design, and its photos (size checked before anything is decoded).
  const faces = {}
  for (const side of SIDES) {
    const { face, code } = parseFace(side, form.get(side))
    if (code) return fail(code)
    faces[side] = face
  }
  const photoSides = SIDES.filter((s) => faces[s].kind === 'photo')
  const photos = {}
  for (const side of photoSides) {
    const { photo, code, status } = await readPhoto(form.get(`${side}Photo`))
    if (code) return fail(code, status)
    photos[side] = photo
  }

  // 2. Paid feature, and the product's template.
  let template
  try {
    if (!(await servable(shop))) return fail('NOT_ENABLED')
    template = await getTemplate(db, shop, productId)
  } catch (error) {
    console.error('engrave: subscription/template lookup failed', shop, productId, error)
    return fail('UNAVAILABLE')
  }
  if (!setUp(template)) {
    if (template?.enabled) console.error('engrave: enabled template is missing its photos or marks', shop, productId)
    return fail('NOT_SET_UP')
  }

  // 3. The cart variant, before anything is spent: an engraved back the product
  // can't sell is refused here, never silently swapped for the blank variant.
  let variantId
  let price
  try {
    ;({ variantId, price } = await chooseVariant({
      shop,
      productId,
      currentVariantId,
      wantBackEngraved: faces.back.kind !== 'blank',
      template,
    }))
  } catch (error) {
    return failFrom(error, ctx)
  }

  // 4. Count the attempt(s): one per AI drawing, or one text preview.
  const kind = photoSides.length ? 'ai' : 'text'
  let attemptIds
  try {
    attemptIds = await reserveEngraveAttempt(db, { shop, clientKey: clientKeyFor(request), kind, count: photoSides.length || 1 })
  } catch (error) {
    if (error?.code === 'LIMIT_CLIENT' || error?.code === 'LIMIT_SHOP') return fail(error.code)
    console.error('engrave: limit check failed', shop, error)
    return fail('UNAVAILABLE')
  }

  let refundable = kind === 'ai'
  try {
    // 5. Everything that can fail without paying: text faces, rim fit, photo
    // decode, the template photos.
    const art = {}
    for (const side of SIDES) {
      if (faces[side].kind !== 'photo') art[side] = await buildFaceArt({ template, face: faces[side] })
    }
    const rims = {}
    for (const side of photoSides) {
      const { rimText, rimStyle } = faces[side]
      if (rimText) rims[side] = await layoutRim({ template, rimText, rimStyle })
    }
    const [normalised, modelPhoto, closeupPhoto] = await Promise.all([
      Promise.all(photoSides.map((side) => normalisePhoto(photos[side].bytes))),
      getObjectBytes(template.modelPhotoRef),
      getObjectBytes(template.closeupPhotoRef),
    ])
    if (!modelPhoto || !closeupPhoto) throw tagged('BAD_TEMPLATE', 'a template photo is missing from storage')

    // 6. AI line art for every photo face, in parallel, traced to vectors.
    // allSettled: a failed side must not answer while the other is still
    // rendering, or that one bills (and records usage) after its attempt was
    // given back. Then only the sides that never billed are released.
    refundable = false
    const billed = photoSides.map(() => false)
    const settled = await Promise.allSettled(
      photoSides.map(async (side, i) => {
        const png = await renderLineArt({
          photo: normalised[i].bytes,
          kind: faces[side].photoKind,
          // Called whenever the OpenAI call returned: that is what billed.
          // The usage row is bookkeeping: its failure must not fail a paid render.
          onUsage: async (usage, model) => {
            billed[i] = true
            if (!usage) return
            try {
              await recordOpenAiUsage(db, { shop, feature: 'engrave', model, ref: `engrave:${attemptIds[i]}`, usage })
            } catch (error) {
              console.error('engrave: could not record OpenAI usage', shop, error?.message ?? error)
            }
          },
        })
        // A portrait fills a round piece; anything else is fitted whole.
        const area = faces[side].photoKind === 'person' ? portraitArea({ template, rim: rims[side] }) : null
        const portrait = area && (await portraitBitmap(png, area))
        const traced = await traceToPaths(portrait ?? (await toBitmap(png)))
        return { png, traced: { ...traced, fillsCircle: Boolean(portrait) } }
      }),
    )
    const failed = settled.find((r) => r.status === 'rejected')
    if (failed) {
      const unbilled = attemptIds.filter((_, i) => !billed[i])
      if (unbilled.length) await releaseEngraveAttempts(db, unbilled)
      throw failed.reason
    }
    const lineArt = settled.map((r) => r.value)
    for (const [i, side] of photoSides.entries()) {
      art[side] = await buildFaceArt({ template, face: faces[side], traced: lineArt[i].traced })
    }

    // 7. Production files. A blank face is drawn with no border so nothing is
    // engraved on it; its guide outline still shows the workshop it is blank.
    const tplFor = (side) => (faces[side].kind === 'blank' ? { ...template, border: 'none' } : template)
    const fileSvg = {}
    const previewSvg = {}
    for (const side of SIDES) {
      fileSvg[side] = faceSvg({ template: tplFor(side), designPaths: art[side].designPaths, mode: 'file' })
      previewSvg[side] = faceSvg({ template: tplFor(side), designPaths: art[side].designPaths, mode: 'preview' })
    }
    const engraved = SIDES.filter((s) => faces[s].kind !== 'blank')
    const [facePdfs, bothPdf] = await Promise.all([
      Promise.all(engraved.map((side) => svgToPdf(fileSvg[side]))),
      twoFacePdf({ frontSvg: fileSvg.front, backSvg: fileSvg.back }),
    ])

    // 8. Previews: the front on the model, and both faces close up.
    const [modelJpg, frontJpg, backJpg] = await asSetup(() =>
      Promise.all([
        renderOnModel({ photo: modelPhoto, ellipse: template.modelEllipse, svg: previewSvg.front }),
        renderCloseUp({ photo: closeupPhoto, mark: template.closeupMark, svg: previewSvg.front }),
        renderCloseUp({ photo: closeupPhoto, mark: template.closeupMark, svg: previewSvg.back }),
      ]),
    )

    // 9. Save, and hand back short-lived links to the previews.
    const files = {}
    for (const [i, side] of photoSides.entries()) {
      files[`${side}.orig`] = { bytes: photos[side].bytes, contentType: photos[side].type }
      files[`${side}.lineart.png`] = { bytes: lineArt[i].png, contentType: 'image/png' }
    }
    for (const [i, side] of engraved.entries()) {
      files[`${side}.svg`] = { bytes: Buffer.from(fileSvg[side], 'utf8'), contentType: 'image/svg+xml' }
      files[`${side}.pdf`] = { bytes: facePdfs[i], contentType: 'application/pdf' }
    }
    files['both.pdf'] = { bytes: bothPdf, contentType: 'application/pdf' }
    files['preview-model.jpg'] = { bytes: modelJpg, contentType: 'image/jpeg' }
    files['preview-front.jpg'] = { bytes: frontJpg, contentType: 'image/jpeg' }
    files['preview-back.jpg'] = { bytes: backJpg, contentType: 'image/jpeg' }

    // The original upload is stored as sent (JPEG, PNG or WebP): its type goes
    // on the face so the workshop download gets the right file extension.
    const withType = (side) => (photos[side] ? { ...faces[side], photoType: photos[side].type } : faces[side])
    const design = await saveDesign(db, { shop, productId, variantId, front: withType('front'), back: withType('back'), files })
    const link = (name) => presignDesignFile({ shop, id: design.id, name, expiresIn: PREVIEW_URL_SECONDS })
    const [model, front, back] = await Promise.all([
      link('preview-model.jpg'),
      link('preview-front.jpg'),
      link('preview-back.jpg'),
    ])
    return json({
      designId: design.id,
      token: design.token,
      code: design.code,
      variantId,
      ...(price ? { price } : {}),
      previews: { model, front, back },
    })
  } catch (error) {
    if (refundable) await releaseEngraveAttempts(db, attemptIds)
    return failFrom(error, ctx)
  }
}
