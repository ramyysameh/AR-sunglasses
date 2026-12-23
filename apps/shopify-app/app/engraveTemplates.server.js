import { tagged } from './errors.server.js'
import { engraveEnabled } from './engraveGate.server.js'
import { MAX_PHOTO_BYTES, putObject } from './storage.server.js'
import { TRYON_NAMESPACE } from './tryonMetafield.server.js'

/**
 * Custom engraving templates: one row per (shop, product) describing the metal
 * piece (shape, sizes, hang hole, border), the back-engraving product option,
 * and the merchant's preview photos with their marks. The storefront API only
 * reads; the admin setup page saves through here.
 *
 * Marks (modelEllipse / closeupMark) are { cx, cy, rx, ry, rot, photoW, photoH }
 * in the stored photo's pixels. photoW / photoH are written when the photo is
 * uploaded (a freshly uploaded photo has a mark of only { photoW, photoH }: not
 * placed yet) and are never taken from the browser, so a mark can be checked
 * against the photo it belongs to.
 */

export const SHAPES = ['circle', 'bar', 'plate']
export const BORDERS = ['none', 'ring', 'double']
export const PHOTO_SLOTS = ['model', 'closeup']
export const MIN_RIM_FONT_MM = 2.2
export const ENGRAVE_ON_KEY = 'engrave_on'

const PRODUCT_GID = /^gid:\/\/shopify\/Product\/(\d+)$/
const SIZE_FIELDS = ['outerWmm', 'outerHmm', 'areaWmm', 'areaHmm']
const MARK_FIELD = { model: 'modelEllipse', closeup: 'closeupMark' }
const PHOTO_FIELD = { model: 'modelPhotoRef', closeup: 'closeupPhotoRef' }
const JPEG = { quality: 90, chromaSubsampling: '4:4:4' }

// Schema defaults, for the first save of a product.
const DEFAULTS = {
  holeDmm: null,
  holeOffsetMm: null,
  border: 'none',
  includeOutline: true,
  mirror: false,
  hairlineMm: 0.1,
  rimFontMm: 2.6,
  backOptionName: null,
  backEngravedValue: null,
  backBlankValue: null,
  modelPhotoRef: null,
  modelEllipse: null,
  closeupPhotoRef: null,
  closeupMark: null,
  enabled: false,
}

const EDITABLE = [
  'shape', ...SIZE_FIELDS, 'holeDmm', 'holeOffsetMm', 'border', 'includeOutline', 'mirror', 'hairlineMm', 'rimFontMm',
  'backOptionName', 'backEngravedValue', 'backBlankValue', 'modelEllipse', 'closeupMark',
]

const numericId = (productId) => PRODUCT_GID.exec(productId ?? '')?.[1] ?? null

function requireShop(shop) {
  // Prisma drops undefined filter values: an empty shop would match every tenant.
  if (!shop || typeof shop !== 'string') throw new TypeError(`engraveTemplates: invalid shop: ${String(shop)}`)
}

/** The product's template row, or null when there is none. */
export async function getTemplate(db, shop, productId) {
  if (!shop || typeof shop !== 'string' || !productId || typeof productId !== 'string') return null
  return (await db.engraveTemplate.findUnique({ where: { shop_productId: { shop, productId } } })) ?? null
}

/* ------------------------------------------------------------- checks */

const isPositive = (v) => Number.isFinite(v) && v > 0

/** A mark the merchant has placed: finite centre inside its photo, radii above zero. */
export function isPlacedMark(m) {
  if (!m || typeof m !== 'object') return false
  if (!['cx', 'cy', 'rx', 'ry'].every((k) => Number.isFinite(m[k]))) return false
  if (!(m.rx > 0 && m.ry > 0)) return false
  if (m.rot !== undefined && !Number.isFinite(m.rot)) return false
  if (isPositive(m.photoW) && isPositive(m.photoH)) {
    return m.cx >= 0 && m.cx <= m.photoW && m.cy >= 0 && m.cy <= m.photoH
  }
  return true
}

function piecesValid(t) {
  return Boolean(t) && SHAPES.includes(t.shape) && SIZE_FIELDS.every((k) => isPositive(t[k]))
}

/** Everything the storefront needs: piece sizes, both photos, both marks placed. */
export function isSetupComplete(t) {
  return Boolean(
    piecesValid(t) && t.modelPhotoRef && isPlacedMark(t.modelEllipse) && t.closeupPhotoRef && isPlacedMark(t.closeupMark),
  )
}

/** 'none' (no row) | 'partial' | 'complete'. */
export function setupState(t) {
  if (!t) return 'none'
  return isSetupComplete(t) ? 'complete' : 'partial'
}

/* --------------------------------------------------------------- save */

function toNumber(v) {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return null
    return Number(s)
  }
  return typeof v === 'number' ? v : Number.NaN
}

function toBool(v) {
  if (typeof v === 'boolean') return v
  return v === 'true' || v === 'on' || v === '1'
}

function toText(v) {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s ? s.slice(0, 255) : null
}

function toMark(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'string') {
    try {
      return JSON.parse(v)
    } catch {
      return { invalid: true }
    }
  }
  return v
}

const COERCE = {
  shape: (v) => (v === null || v === undefined ? null : String(v)),
  outerWmm: toNumber,
  outerHmm: toNumber,
  areaWmm: toNumber,
  areaHmm: toNumber,
  holeDmm: toNumber,
  holeOffsetMm: toNumber,
  border: (v) => (v === null || v === undefined ? null : String(v)),
  includeOutline: toBool,
  mirror: toBool,
  hairlineMm: toNumber,
  rimFontMm: toNumber,
  backOptionName: toText,
  backEngravedValue: toText,
  backBlankValue: toText,
  modelEllipse: toMark,
  closeupMark: toMark,
}

// The hole is centred across the piece, its centre holeOffsetMm below the top edge.
function holeInside(t) {
  const r = t.holeDmm / 2
  const cx = t.outerWmm / 2
  const cy = t.holeOffsetMm
  if (t.shape === 'circle') {
    const R = t.outerWmm / 2
    return Math.hypot(cx - R, cy - R) + r <= R + 1e-9
  }
  return cy - r >= 0 && cy + r <= t.outerHmm + 1e-9 && r * 2 <= t.outerWmm
}

const SIZE_LABEL = {
  outerWmm: 'piece width',
  outerHmm: 'piece height',
  areaWmm: 'engraving area width',
  areaHmm: 'engraving area height',
}

/**
 * How far the drawn border's ink reaches outside the engraving area, in mm:
 * engraveFace draws a 0.4 mm ring centred 0.6 mm out (outer edge 0.8 mm), and
 * a double border adds a second ring 0.8 mm further (outer edge 1.6 mm).
 * test/engraveFace.server.test.js checks these against the drawn rings.
 */
export const BORDER_EXTENT_MM = { none: 0, ring: 0.8, double: 1.6 }
export const HOLE_CLEARANCE_MM = 0.5

// Distance from the hang hole's edge to the engraving area grown by its border
// (negative when they overlap). The area is centred in the piece.
function holeGap(t, extent) {
  const hx = t.outerWmm / 2
  const hy = t.holeOffsetMm
  const hr = t.holeDmm / 2
  const cx = t.outerWmm / 2
  const cy = t.outerHmm / 2
  if (t.shape === 'circle') return Math.hypot(hx - cx, hy - cy) - hr - (t.areaWmm / 2 + extent)
  const dx = Math.max(0, Math.abs(hx - cx) - (t.areaWmm / 2 + extent))
  const dy = Math.max(0, Math.abs(hy - cy) - (t.areaHmm / 2 + extent))
  return Math.hypot(dx, dy) - hr
}

const SIZE_EPS = 1e-9

function validate(t, options) {
  const errors = {}
  if (!SHAPES.includes(t.shape)) errors.shape = 'Choose round, bar or plate.'
  for (const k of SIZE_FIELDS) {
    if (!isPositive(t[k])) errors[k] = `Enter the ${SIZE_LABEL[k]} in mm (above 0).`
  }
  if (!BORDERS.includes(t.border)) errors.border = 'Choose a border.'
  // The area plus whatever border is drawn round it must stay on the piece.
  const extent = BORDER_EXTENT_MM[t.border] ?? 0
  const withBorder = extent ? ` With the ${t.border === 'double' ? 'double ' : ''}border (${extent} mm each side) it must fit inside the piece: make the area smaller or choose a thinner border.` : ''
  if (!errors.areaWmm && !errors.outerWmm && t.areaWmm + 2 * extent > t.outerWmm + SIZE_EPS) {
    errors.areaWmm = extent ? `The engraving area is too wide for this piece.${withBorder}` : 'The engraving area can’t be wider than the piece.'
  }
  if (t.shape !== 'circle' && !errors.areaHmm && !errors.outerHmm && t.areaHmm + 2 * extent > t.outerHmm + SIZE_EPS) {
    errors.areaHmm = extent ? `The engraving area is too tall for this piece.${withBorder}` : 'The engraving area can’t be taller than the piece.'
  }

  if (t.holeDmm !== null) {
    if (!isPositive(t.holeDmm)) errors.holeDmm = 'Enter the hole size in mm (above 0), or leave it empty.'
    else if (t.holeOffsetMm === null || !Number.isFinite(t.holeOffsetMm) || t.holeOffsetMm < 0) {
      errors.holeOffsetMm = 'Enter how far the hole centre is from the top edge, in mm.'
    } else if (!errors.outerWmm && !errors.outerHmm && !errors.shape && !holeInside(t)) {
      errors.holeDmm = 'The hole must sit wholly inside the piece. Check its size and position.'
    } else if (
      !SIZE_FIELDS.some((k) => errors[k]) &&
      !errors.shape &&
      !errors.border &&
      holeGap(t, extent) < HOLE_CLEARANCE_MM - SIZE_EPS
    ) {
      // The laser cuts the hole out of the piece: nothing engraved may reach it.
      errors.holeDmm = extent
        ? `The hole must stay at least ${HOLE_CLEARANCE_MM} mm clear of the engraving area and its border (${extent} mm round the area). Make the area smaller, move the hole nearer the edge, or choose a thinner border.`
        : `The hole must stay at least ${HOLE_CLEARANCE_MM} mm clear of the engraving area. Make the area smaller or move the hole nearer the edge.`
    }
  } else if (t.holeOffsetMm !== null && !Number.isFinite(t.holeOffsetMm)) {
    errors.holeOffsetMm = 'Enter a number in mm, or leave it empty.'
  }

  if (!isPositive(t.hairlineMm)) errors.hairlineMm = 'Enter the outline line width in mm (above 0).'
  if (!(Number.isFinite(t.rimFontMm) && t.rimFontMm >= MIN_RIM_FONT_MM)) {
    errors.rimFontMm = `Text around a photo must be at least ${MIN_RIM_FONT_MM} mm high to engrave clearly.`
  }

  if (t.backOptionName) {
    const option = options ? options.find((o) => o.name === t.backOptionName) : null
    if (options && !option) errors.backOptionName = 'Choose one of this product’s options.'
    const known = (v) => !option || option.values.includes(v)
    if (!t.backEngravedValue || !known(t.backEngravedValue)) errors.backEngravedValue = 'Choose the value for “back engraved”.'
    if (!t.backBlankValue || !known(t.backBlankValue)) errors.backBlankValue = 'Choose the value for “back left blank”.'
    else if (t.backBlankValue === t.backEngravedValue) errors.backBlankValue = 'Choose two different values.'
  }
  return errors
}

function checkMark(field, mark, stored) {
  const photoW = stored?.photoW
  const photoH = stored?.photoH
  if (!isPositive(photoW) || !isPositive(photoH)) return { error: 'Upload the photo first, then mark the piece on it.' }
  if (!mark || typeof mark !== 'object' || mark.invalid) return { error: 'Mark the piece on the photo again.' }
  const next = { cx: mark.cx, cy: mark.cy, rx: mark.rx, ry: mark.ry, rot: mark.rot ?? 0, photoW, photoH }
  if (!['cx', 'cy', 'rx', 'ry', 'rot'].every((k) => Number.isFinite(next[k]))) return { error: 'Mark the piece on the photo again.' }
  if (!(next.rx > 0 && next.ry > 0)) return { error: 'The mark is too small. Drag its handles to cover the piece.' }
  if (next.cx < 0 || next.cx > photoW || next.cy < 0 || next.cy > photoH) {
    return { error: 'The centre of the mark must be on the photo.' }
  }
  return { mark: next }
}

/**
 * Save some or all of a product's template fields (form strings or typed
 * values). Merged onto the saved row, the whole result is checked; nothing is
 * written unless all of it is valid. `options` (the product's real options,
 * [{ name, values }]) limits the back-engraving choice to what the product has.
 * Returns { errors: null, template } or { errors: { field: message } }.
 */
export async function saveTemplate(db, { shop, productId, fields, options = null }) {
  requireShop(shop)
  if (!numericId(productId)) return { errors: { productId: 'That product could not be found. Refresh the page.' } }
  const existing = await getTemplate(db, shop, productId)
  const changes = {}
  for (const k of EDITABLE) {
    if (fields?.[k] !== undefined) changes[k] = COERCE[k](fields[k])
  }
  const next = { ...DEFAULTS, ...(existing ?? {}), ...changes }

  // A round piece has one diameter (and so does its engraving circle).
  if (next.shape === 'circle') {
    next.outerHmm = next.outerWmm
    next.areaHmm = next.areaWmm
  }
  if (next.holeDmm === null || next.holeDmm === 0) {
    next.holeDmm = null
    if (changes.holeDmm !== undefined) next.holeOffsetMm = null
  }
  if (!next.backOptionName) {
    next.backOptionName = null
    next.backEngravedValue = null
    next.backBlankValue = null
  }

  const errors = validate(next, options)
  for (const which of PHOTO_SLOTS) {
    const field = MARK_FIELD[which]
    if (changes[field] === undefined) continue
    const out = checkMark(field, changes[field], existing?.[field])
    if (out.error) errors[field] = out.error
    else next[field] = out.mark
  }
  if (Object.keys(errors).length) return { errors }

  const data = {}
  for (const k of EDITABLE) data[k] = next[k]
  for (const k of [...SIZE_FIELDS, 'shape']) if (data[k] === null) delete data[k]
  const template = await db.engraveTemplate.upsert({
    where: { shop_productId: { shop, productId } },
    create: { shop, productId, ...data },
    update: data,
  })
  return { errors: null, template }
}

/* ------------------------------------------------------------- enable */

const SET_MUTATION = `#graphql
  mutation EngraveOn($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { field message }
    }
  }`

async function writeEngraveOn(admin, productId, enabled) {
  const res = await admin.graphql(SET_MUTATION, {
    variables: {
      metafields: [{ ownerId: productId, namespace: TRYON_NAMESPACE, key: ENGRAVE_ON_KEY, type: 'boolean', value: String(enabled) }],
    },
  })
  const body = await res.json()
  const errors = [...(body?.data?.metafieldsSet?.userErrors ?? []), ...(body?.errors ?? [])]
  if (errors.length) throw tagged('METAFIELD_FAILED', errors.map((e) => e?.message).join('; '))
}

/**
 * Switch custom engraving on or off for one product. The storefront metafield
 * ($app:tryon.engrave_on, what the theme block reads) is written first: if it
 * fails nothing changes, and the row (the server's gate) is only updated once
 * shoppers will actually see the new state. Same order as setProductPhotoTryon.
 */
export async function setTemplateEnabled({ db, admin, shop, productId, enabled }) {
  if (!engraveEnabled(shop)) throw tagged('NOT_ENABLED', 'custom engraving is not enabled for this shop')
  if (!numericId(productId)) throw tagged('BAD_PRODUCT', 'not a product id')
  const template = await getTemplate(db, shop, productId)
  const on = enabled === true
  if (on && !isSetupComplete(template)) throw tagged('NOT_COMPLETE', 'finish the setup before switching engraving on')
  if (!template) return { productId, enabled: false }
  await writeEngraveOn(admin, productId, on)
  await db.engraveTemplate.update({ where: { shop_productId: { shop, productId } }, data: { enabled: on } })
  return { productId, enabled: on }
}

/* ------------------------------------------------------------- photos */

/** engrave/<shop>/templates/<numeric product id>/<which>.jpg */
export function templatePhotoKey(shop, productId, which) {
  requireShop(shop)
  const id = numericId(productId)
  if (!id) throw tagged('BAD_PRODUCT', 'not a product id')
  if (!PHOTO_SLOTS.includes(which)) throw tagged('BAD_WHICH', `unknown template photo: ${which}`)
  return `engrave/${shop}/templates/${id}/${which}.jpg`
}

/**
 * Store a template photo: decoded, turned upright (EXIF), capped in size by
 * normalisePhoto, saved as JPEG. Returns { ref, width, height } (the stored
 * photo's pixels, which the marks are measured in).
 */
export async function uploadTemplatePhoto({ shop, productId, which, bytes, put = putObject }) {
  const ref = templatePhotoKey(shop, productId, which)
  // Loaded here, not at the top: the Workspace page imports this module for
  // loadEngravingPanel on every load and must not pay for sharp / potrace.
  const [{ default: sharp }, { normalisePhoto }] = await Promise.all([import('sharp'), import('./engraveLineArt.server.js')])
  const photo = await normalisePhoto(bytes)
  const jpeg = await sharp(photo.bytes).flatten({ background: '#ffffff' }).jpeg(JPEG).toBuffer()
  await put(ref, jpeg, 'image/jpeg')
  return { ref, width: photo.width, height: photo.height }
}

/**
 * Replace one of a product's photos. Refused while engraving is on (the key is
 * fixed, so shoppers would see the new photo with the old mark); the old mark
 * is dropped, keeping only the new photo's size until the merchant marks it.
 */
export async function replaceTemplatePhoto({ db, shop, productId, which, bytes, upload = uploadTemplatePhoto }) {
  requireShop(shop)
  if (!PHOTO_SLOTS.includes(which)) throw tagged('BAD_WHICH', `unknown template photo: ${which}`)
  const template = await getTemplate(db, shop, productId)
  if (!template) throw tagged('NO_TEMPLATE', 'save the piece before adding photos')
  if (template.enabled) throw tagged('TURN_OFF_FIRST', 'turn engraving off before changing photos')
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw tagged('BAD_PHOTO', 'no photo')
  if (bytes.length > MAX_PHOTO_BYTES) throw tagged('PHOTO_TOO_BIG', 'photo is over 10 MB')
  const { ref, width, height } = await upload({ shop, productId, which, bytes })
  await db.engraveTemplate.update({
    where: { shop_productId: { shop, productId } },
    data: { [PHOTO_FIELD[which]]: ref, [MARK_FIELD[which]]: { photoW: width, photoH: height } },
  })
  return { ref, width, height }
}

/* --------------------------------------------------------- workspace */

// Enough for the stores this is built for; the card says so if there are more.
export const PRODUCT_LIST_LIMIT = 100

const PRODUCTS_QUERY = `#graphql
  query EngravingProducts($first: Int!) {
    products(first: $first, sortKey: TITLE) {
      nodes {
        id
        title
        featuredMedia { preview { image { url } } }
      }
      pageInfo { hasNextPage }
    }
  }`

/**
 * The Workspace card's data, or null when the shop doesn't have custom
 * engraving (the card is not rendered at all then).
 */
export async function loadEngravingPanel({ db, admin, shop }) {
  if (!engraveEnabled(shop)) return null
  const [rows, res] = await Promise.all([
    db.engraveTemplate.findMany({ where: { shop } }),
    admin.graphql(PRODUCTS_QUERY, { variables: { first: PRODUCT_LIST_LIMIT } }),
  ])
  const byProduct = new Map(rows.map((row) => [row.productId, row]))
  const body = await res.json()
  const nodes = body?.data?.products?.nodes ?? []
  return {
    products: nodes.map((node) => {
      const t = byProduct.get(node.id) ?? null
      return {
        productId: node.id,
        title: node.title,
        image: node.featuredMedia?.preview?.image?.url ?? null,
        setup: setupState(t),
        enabled: Boolean(t?.enabled),
      }
    }),
    hasMore: Boolean(body?.data?.products?.pageInfo?.hasNextPage),
  }
}
