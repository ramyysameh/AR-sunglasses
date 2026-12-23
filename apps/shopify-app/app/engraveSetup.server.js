import { tagged } from './errors.server.js'
import { engraveEnabled } from './engraveGate.server.js'
import { getObjectBytes } from './storage.server.js'
import {
  getTemplate,
  isSetupComplete,
  replaceTemplatePhoto,
  saveTemplate,
  setTemplateEnabled,
  PHOTO_SLOTS,
} from './engraveTemplates.server.js'

/**
 * The admin product-setup page's server side (app.engraving.$productId):
 * the product's real options, the merchant-facing preview, and one action
 * handler per form intent. The route checks engraveEnabled(shop) first; the
 * handler checks it again so nothing here runs for a shop without the feature.
 */

const PRODUCT_QUERY = `#graphql
  query EngraveSetupProduct($id: ID!) {
    product(id: $id) {
      id
      title
      featuredMedia { preview { image { url } } }
      options { name optionValues { name } }
    }
  }`

/** { id, title, image, options: [{ name, values }] }, or null when the product isn't this shop's. */
export async function loadProductForSetup(admin, productId) {
  const res = await admin.graphql(PRODUCT_QUERY, { variables: { id: productId } })
  const product = (await res.json())?.data?.product
  if (!product) return null
  return {
    id: product.id,
    title: product.title,
    image: product.featuredMedia?.preview?.image?.url ?? null,
    options: (product.options ?? []).map((o) => ({ name: o.name, values: (o.optionValues ?? []).map((v) => v.name) })),
  }
}

// The sample the Preview button draws: a short Arabic name in Ruqaa, the
// storefront's most common design.
export const SAMPLE_FACE = { kind: 'text', text: 'أحمد', style: 'ruqaa' }

const dataUrl = (jpeg) => `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`

/**
 * The sample design drawn the way shoppers will see it: on the model photo
 * and close up. Same engine as the storefront (buildFaceArt, faceSvg,
 * renderOnModel / renderCloseUp). Returns JPEG data URLs.
 */
export async function previewTemplate({ template, readObject = getObjectBytes }) {
  if (!isSetupComplete(template)) throw tagged('NOT_COMPLETE', 'setup is not complete')
  // Loaded on use: this module sits in the admin server bundle, whose every
  // cold start would otherwise load sharp and the text engine.
  const [{ buildFaceArt, faceSvg }, { renderCloseUp, renderOnModel }] = await Promise.all([
    import('./engraveFace.server.js'),
    import('./engravePreview.server.js'),
  ])
  const art = await buildFaceArt({ template, face: SAMPLE_FACE })
  const svg = faceSvg({ template, designPaths: art.designPaths, mode: 'preview' })
  const [model, closeup] = await Promise.all([readObject(template.modelPhotoRef), readObject(template.closeupPhotoRef)])
  if (!model || !closeup) throw tagged('PHOTO_MISSING', 'a template photo is missing from storage')
  const [onModel, closeUp] = await Promise.all([
    renderOnModel({ photo: model, ellipse: template.modelEllipse, svg }),
    renderCloseUp({ photo: closeup, mark: template.closeupMark, svg }),
  ])
  return { onModel: dataUrl(onModel), closeUp: dataUrl(closeUp) }
}

const MESSAGES = {
  NOT_ENABLED: 'Custom engraving is not available for this store.',
  BAD_PRODUCT: 'That product could not be found. Refresh the page.',
  NOT_COMPLETE: 'Finish the piece, both photos and both marks first.',
  NO_TEMPLATE: 'Save the piece first, then add the photos.',
  TURN_OFF_FIRST: 'Turn engraving off for this product before changing its photos.',
  BAD_WHICH: 'Something went wrong. Reload the page and try again.',
  BAD_PHOTO: 'Use a JPG, PNG or WebP photo at least 256 pixels on each side.',
  PHOTO_TOO_BIG: 'That photo is over 10 MB. Use a smaller one.',
  PHOTO_MISSING: 'A photo is missing. Upload both photos again.',
  METAFIELD_FAILED: "Shopify didn't save the change. Try again.",
  HOLE_COLLISION: 'Engraving would reach the hang hole. Make the engraving area smaller, or move or shrink the hole.',
  BAD_MARK: 'A mark is much bigger than its photo. Mark the piece on both photos again.',
  BAD_ELLIPSE: 'A mark on one of the photos is not valid. Mark the piece on both photos again.',
  BAD_TEMPLATE: "The piece's sizes don't work together. Check the sizes and the text-around-photo size.",
  BAD_SVG: "The piece's sizes don't work together. Check the sizes.",
  RIM_TOO_LONG: "Text around a photo wouldn't fit on this piece. Make the piece or engraving area bigger, or the text size smaller.",
  RIM_NOT_SUPPORTED: 'Text around a photo is only for round pieces.',
  TEXT_TOO_LONG: 'The engraving area is too small for a name. Make it bigger.',
  TEXT_EMPTY: 'The sample text could not be drawn. Try again.',
  UNSUPPORTED_CHAR: 'The sample text could not be drawn. Try again.',
}

/** A merchant-facing sentence for an engine or setup error code. */
export function setupErrorMessage(code) {
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : 'Something went wrong. Try again.'
}

const PIECE_FIELDS = [
  'shape', 'outerWmm', 'outerHmm', 'areaWmm', 'areaHmm', 'holeDmm', 'holeOffsetMm', 'border', 'includeOutline',
  'mirror', 'hairlineMm', 'rimFontMm', 'backOptionName', 'backEngravedValue', 'backBlankValue',
]
const MARK_FIELD = { model: 'modelEllipse', closeup: 'closeupMark' }

function failure(intent, error, extra = {}) {
  const known = Object.hasOwn(MESSAGES, error?.code)
  if (!known) console.error('engraving setup failed', intent, error)
  return { intent, ok: false, code: error?.code ?? 'SERVER_ERROR', error: setupErrorMessage(error?.code), ...extra }
}

/**
 * One form post from the setup page. intent:
 *   save-piece   the piece + back option fields
 *   save-mark    which = model | closeup, ellipse = JSON { cx, cy, rx, ry, rot }
 *   upload-photo which, photo = File
 *   preview      draws the sample design
 *   set-enabled  enabled = 'true' | 'false'
 */
export async function handleEngravingAction({ form, db, admin, shop, productId, deps = {} }) {
  const intent = String(form.get('intent') ?? '')
  if (!engraveEnabled(shop)) return failure(intent, tagged('NOT_ENABLED', 'not enabled'))
  const which = String(form.get('which') ?? '')
  try {
    if (intent === 'save-piece') {
      const product = await (deps.loadProduct ?? loadProductForSetup)(admin, productId)
      if (!product) throw tagged('BAD_PRODUCT', 'product not found')
      const fields = {}
      for (const k of PIECE_FIELDS) {
        const v = form.get(k)
        if (v !== null) fields[k] = String(v)
      }
      const { errors } = await saveTemplate(db, { shop, productId, fields, options: product.options })
      return errors ? { intent, ok: false, errors, error: 'Check the highlighted fields.' } : { intent, ok: true }
    }
    if (intent === 'save-mark') {
      if (!PHOTO_SLOTS.includes(which)) throw tagged('BAD_WHICH', which)
      const field = MARK_FIELD[which]
      if (!(await getTemplate(db, shop, productId))) throw tagged('NO_TEMPLATE', 'no template')
      const { errors } = await saveTemplate(db, { shop, productId, fields: { [field]: String(form.get('ellipse') ?? '') } })
      return errors ? { intent, which, ok: false, errors, error: Object.values(errors)[0] } : { intent, which, ok: true }
    }
    if (intent === 'upload-photo') {
      const file = form.get('photo')
      if (!file || typeof file.arrayBuffer !== 'function') throw tagged('BAD_PHOTO', 'no file')
      if (file.size > 10 * 1024 * 1024) throw tagged('PHOTO_TOO_BIG', 'too big')
      const bytes = Buffer.from(await file.arrayBuffer())
      await (deps.replacePhoto ?? replaceTemplatePhoto)({ db, shop, productId, which, bytes })
      return { intent, which, ok: true }
    }
    if (intent === 'preview') {
      const template = await getTemplate(db, shop, productId)
      const preview = await (deps.preview ?? previewTemplate)({ template })
      return { intent, ok: true, preview }
    }
    if (intent === 'set-enabled') {
      const enabled = form.get('enabled') === 'true'
      await setTemplateEnabled({ db, admin, shop, productId, enabled })
      return { intent, ok: true, enabled }
    }
    return failure(intent, tagged('BAD_WHICH', `unknown intent ${intent}`))
  } catch (error) {
    return failure(intent, error, which ? { which } : {})
  }
}
