/* eslint-disable react/prop-types -- page-local components fed by this route's loader */
import { boundary } from '@shopify/shopify-app-react-router/server'
import { useAppBridge } from '@shopify/app-bridge-react'
import { useEffect, useRef, useState } from 'react'
import { redirect, useFetcher, useLoaderData } from 'react-router'
import { authenticate } from '../shopify.server'
import db from '../db.server'
import { engraveEnabled } from '../engraveGate.server'
import { getTemplate, isPlacedMark, setupState } from '../engraveTemplates.server'
import { handleEngravingAction, loadProductForSetup } from '../engraveSetup.server'
import { presignGet } from '../storage.server'
import EllipseMarker, { defaultEllipse } from '../components/EllipseMarker'

// Product setup for custom engraving: the piece, the back-engraving option,
// two photos with the piece marked on each, a preview, and the on/off switch.
//
// Polaris s-* fields are read through ref + addEventListener (useFieldEvents):
// React 18 drops onChange (and most event props) on custom elements. Only
// onClick on s-button is used as a React prop. The photo picker is a native
// <input type="file">, where React's onChange works.

const PHOTO_URL_SECONDS = 900
// Same floor as engraveTemplates.server (MIN_RIM_FONT_MM); a .server import can't reach the page code.
const MIN_RIM_FONT_MM = 2.2
const UPLOAD_MAX_SIDE = 2048
const UPLOAD_MAX_BYTES = 4 * 1024 * 1024 // Vercel refuses request bodies over 4.5 MB

const productGid = (id) => (/^\d+$/.test(id ?? '') ? `gid://shopify/Product/${id}` : null)

async function photoFor(template, which) {
  const ref = which === 'model' ? template?.modelPhotoRef : template?.closeupPhotoRef
  const mark = which === 'model' ? template?.modelEllipse : template?.closeupMark
  if (!ref || !(mark?.photoW > 0 && mark?.photoH > 0)) return null
  try {
    return {
      url: await presignGet(ref, { expiresIn: PHOTO_URL_SECONDS }),
      width: mark.photoW,
      height: mark.photoH,
      mark: isPlacedMark(mark) ? { cx: mark.cx, cy: mark.cy, rx: mark.rx, ry: mark.ry, rot: mark.rot ?? 0 } : null,
    }
  } catch (error) {
    console.error('engraving setup: photo link failed', ref, error?.message)
    return null
  }
}

const PIECE_KEYS = [
  'shape', 'outerWmm', 'outerHmm', 'areaWmm', 'areaHmm', 'holeDmm', 'holeOffsetMm', 'border', 'includeOutline',
  'mirror', 'hairlineMm', 'rimFontMm', 'backOptionName', 'backEngravedValue', 'backBlankValue',
]

export const loader = async ({ request, params }) => {
  const { session, admin } = await authenticate.admin(request)
  const shop = session.shop
  if (!engraveEnabled(shop)) return redirect('/app')
  const productId = productGid(params.productId)
  if (!productId) return redirect('/app')
  const product = await loadProductForSetup(admin, productId)
  if (!product) return { notFound: true }
  const template = await getTemplate(db, shop, productId)
  const [model, closeup] = await Promise.all([photoFor(template, 'model'), photoFor(template, 'closeup')])
  const piece = {}
  for (const k of PIECE_KEYS) piece[k] = template ? template[k] : null
  return {
    notFound: false,
    product,
    hasTemplate: Boolean(template),
    piece,
    enabled: Boolean(template?.enabled),
    setup: setupState(template),
    photos: { model, closeup },
  }
}

export const action = async ({ request, params }) => {
  const { session, admin } = await authenticate.admin(request)
  const shop = session.shop
  if (!engraveEnabled(shop)) return redirect('/app')
  const productId = productGid(params.productId)
  if (!productId) return redirect('/app')
  const form = await request.formData()
  return handleEngravingAction({ form, db, admin, shop, productId })
}

/* ------------------------------------------------------------ client */

/** Calls onValue(element) on every input / change event of a Polaris field. */
function useFieldEvents(onValue) {
  const ref = useRef(null)
  const latest = useRef(onValue)
  latest.current = onValue
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const handler = (event) => latest.current(event.currentTarget)
    el.addEventListener('input', handler)
    el.addEventListener('change', handler)
    return () => {
      el.removeEventListener('input', handler)
      el.removeEventListener('change', handler)
    }
  }, [])
  return ref
}

const asText = (v) => (v === null || v === undefined ? '' : String(v))

function NumberField({ label, value, onValue, error, details, suffix = 'mm', step = '0.1' }) {
  const ref = useFieldEvents((el) => onValue(el.value))
  return (
    <s-number-field
      ref={ref}
      label={label}
      value={asText(value)}
      suffix={suffix}
      step={step}
      min="0"
      {...(details ? { details } : {})}
      {...(error ? { error } : {})}
    ></s-number-field>
  )
}

function SelectField({ label, value, onValue, options, error, details }) {
  const ref = useFieldEvents((el) => onValue(el.value))
  return (
    <s-select ref={ref} label={label} value={value ?? ''} {...(error ? { error } : {})} {...(details ? { details } : {})}>
      {options.map((o) => (
        // Spread, not selected={false}: React 18 writes booleans on custom
        // elements as attribute strings, and selected="false" still selects.
        <s-option key={o.value} value={o.value} {...((value ?? '') === o.value ? { selected: true } : {})}>
          {o.label}
        </s-option>
      ))}
    </s-select>
  )
}

function CheckboxField({ label, checked, onValue, details }) {
  const ref = useFieldEvents((el) => onValue(Boolean(el.checked)))
  return <s-checkbox ref={ref} label={label} {...(checked ? { checked: true } : {})} {...(details ? { details } : {})}></s-checkbox>
}

function useResultToast(fetcher, message) {
  const shopify = useAppBridge()
  const seen = useRef(null)
  useEffect(() => {
    const data = fetcher.data
    if (!data || seen.current === data) return
    seen.current = data
    if (data.ok && message) shopify.toast.show(typeof message === 'function' ? message(data) : message)
  }, [fetcher.data, message, shopify])
}

function ErrorBanner({ data }) {
  if (!data || data.ok || !data.error) return null
  return <s-banner tone="critical">{data.error}</s-banner>
}

function PieceSection({ initial, options, disabled }) {
  const fetcher = useFetcher()
  useResultToast(fetcher, 'Piece saved')
  const [piece, setPiece] = useState(() => ({
    shape: 'circle', border: 'none', includeOutline: true, mirror: false, hairlineMm: 0.1, rimFontMm: 2.6, ...stripNulls(initial),
  }))
  const set = (k) => (v) => setPiece((p) => ({ ...p, [k]: v }))
  const errors = fetcher.data?.errors ?? {}
  const round = piece.shape === 'circle'
  const backOption = options.find((o) => o.name === piece.backOptionName)
  const values = (backOption?.values ?? []).map((v) => ({ value: v, label: v }))

  const save = () => {
    const body = { intent: 'save-piece' }
    for (const k of PIECE_KEYS) body[k] = asText(piece[k])
    if (round) {
      body.outerHmm = body.outerWmm
      body.areaHmm = body.areaWmm
    }
    fetcher.submit(body, { method: 'post' })
  }

  return (
    <s-section heading="The piece">
      <s-stack direction="block" gap="base">
        <ErrorBanner data={fetcher.data?.errors ? null : fetcher.data} />
        <s-paragraph color="subdued">Real sizes in millimetres, measured on the piece itself.</s-paragraph>
        <SelectField
          label="Shape"
          value={piece.shape}
          onValue={set('shape')}
          error={errors.shape}
          options={[
            { value: 'circle', label: 'Round (medallion)' },
            { value: 'bar', label: 'Bar' },
            { value: 'plate', label: 'Plate (rectangle)' },
          ]}
          details="A piece that hangs from a tab above a round face is set up as round."
        />
        {round ? (
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <NumberField label="Piece diameter" value={piece.outerWmm} onValue={set('outerWmm')} error={errors.outerWmm} />
            <NumberField label="Engraving area diameter" value={piece.areaWmm} onValue={set('areaWmm')} error={errors.areaWmm} />
          </s-grid>
        ) : (
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <NumberField label="Piece width" value={piece.outerWmm} onValue={set('outerWmm')} error={errors.outerWmm} />
            <NumberField label="Piece height" value={piece.outerHmm} onValue={set('outerHmm')} error={errors.outerHmm} />
            <NumberField label="Engraving area width" value={piece.areaWmm} onValue={set('areaWmm')} error={errors.areaWmm} />
            <NumberField label="Engraving area height" value={piece.areaHmm} onValue={set('areaHmm')} error={errors.areaHmm} />
          </s-grid>
        )}
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <NumberField
            label="Hang hole diameter"
            value={piece.holeDmm}
            onValue={set('holeDmm')}
            error={errors.holeDmm}
            details="Leave empty if the hanging loop is outside the engraved area."
          />
          <NumberField
            label="Hole centre from the top edge"
            value={piece.holeOffsetMm}
            onValue={set('holeOffsetMm')}
            error={errors.holeOffsetMm}
          />
        </s-grid>
        <SelectField
          label="Border"
          value={piece.border}
          onValue={set('border')}
          error={errors.border}
          options={[
            { value: 'none', label: 'No border' },
            { value: 'ring', label: 'One line around the engraving' },
            { value: 'double', label: 'Two lines around the engraving' },
          ]}
        />
        {round && (
          <NumberField
            label="Text around a photo: letter height"
            value={piece.rimFontMm}
            onValue={set('rimFontMm')}
            error={errors.rimFontMm}
            details={`At least ${MIN_RIM_FONT_MM} mm.`}
          />
        )}
        <s-heading>Workshop file</s-heading>
        <CheckboxField
          label="Draw the piece outline (red hairline guide)"
          checked={piece.includeOutline}
          onValue={set('includeOutline')}
        />
        <NumberField label="Outline line width" value={piece.hairlineMm} onValue={set('hairlineMm')} error={errors.hairlineMm} step="0.01" />
        <CheckboxField label="Mirror the file (for engraving from the back)" checked={piece.mirror} onValue={set('mirror')} />

        <s-heading>Back engraving</s-heading>
        <s-paragraph color="subdued">
          If the product has an option for engraving the back (for example a different price), choose it and its two
          values. The right one is picked for the shopper.
        </s-paragraph>
        <SelectField
          label="Product option"
          value={piece.backOptionName ?? ''}
          onValue={(v) => setPiece((p) => ({ ...p, backOptionName: v || null, backEngravedValue: null, backBlankValue: null }))}
          error={errors.backOptionName}
          options={[{ value: '', label: 'No back option' }, ...options.map((o) => ({ value: o.name, label: o.name }))]}
        />
        {backOption && (
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <SelectField
              label="Value when the back is engraved"
              value={piece.backEngravedValue ?? ''}
              onValue={set('backEngravedValue')}
              error={errors.backEngravedValue}
              options={[{ value: '', label: 'Choose' }, ...values]}
            />
            <SelectField
              label="Value when the back is blank"
              value={piece.backBlankValue ?? ''}
              onValue={set('backBlankValue')}
              error={errors.backBlankValue}
              options={[{ value: '', label: 'Choose' }, ...values]}
            />
          </s-grid>
        )}
        {fetcher.data?.errors && <s-text tone="critical">{fetcher.data.error}</s-text>}
        <s-button variant="primary" disabled={disabled || fetcher.state !== 'idle'} onClick={save}>Save piece</s-button>
      </s-stack>
    </s-section>
  )
}

function stripNulls(obj) {
  return Object.fromEntries(Object.entries(obj ?? {}).filter(([, v]) => v !== null && v !== undefined))
}

/** Shrink a photo in the browser (upright, longest side UPLOAD_MAX_SIDE, JPEG) so the upload stays small. */
async function shrinkPhoto(file) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const k = Math.min(1, UPLOAD_MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * k)
    canvas.height = Math.round(bitmap.height * k)
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
    if (blob) return new File([blob], 'photo.jpg', { type: 'image/jpeg' })
  } catch {
    // fall through: send the original if it is small enough
  }
  return file
}

const PHOTO_COPY = {
  model: {
    heading: 'Photo on a model',
    help: 'A photo of someone wearing the piece, facing the camera. Then drag the yellow mark over the face of the piece.',
  },
  closeup: {
    heading: 'Close-up photo',
    help: 'A flat, straight-on photo of the piece alone. Then fit the yellow mark to the outer edge of the piece.',
  },
}

function PhotoSection({ which, photo, canUpload, blockedReason }) {
  const upload = useFetcher()
  const marker = useFetcher()
  useResultToast(upload, 'Photo uploaded')
  useResultToast(marker, 'Mark saved')
  const [mark, setMark] = useState(photo?.mark ?? null)
  const [localError, setLocalError] = useState(null)
  const photoKey = photo?.url?.split('?')[0]
  // A new photo comes with no mark: start again from the default.
  useEffect(() => setMark(photo?.mark ?? null), [photoKey, photo?.mark?.cx, photo?.mark?.cy]) // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setLocalError(null)
    const small = await shrinkPhoto(file)
    if (small.size > UPLOAD_MAX_BYTES) {
      setLocalError('That photo is too large. Use a JPG or PNG under 4 MB.')
      return
    }
    const body = new FormData()
    body.set('intent', 'upload-photo')
    body.set('which', which)
    body.set('photo', small)
    upload.submit(body, { method: 'post', encType: 'multipart/form-data' })
  }

  const saveMark = () => {
    const value = mark ?? defaultEllipse(photo.width, photo.height)
    marker.submit({ intent: 'save-mark', which, ellipse: JSON.stringify(value) }, { method: 'post' })
  }

  const copy = PHOTO_COPY[which]
  const uploading = upload.state !== 'idle'
  return (
    <s-section heading={copy.heading}>
      <s-stack direction="block" gap="base">
        <s-paragraph color="subdued">{copy.help}</s-paragraph>
        <ErrorBanner data={upload.data} />
        <ErrorBanner data={marker.data} />
        {localError && <s-banner tone="critical">{localError}</s-banner>}
        {canUpload ? (
          <label>
            <s-text>{photo ? 'Replace the photo: ' : 'Choose a photo: '}</s-text>
            <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} onChange={choose} />
          </label>
        ) : (
          <s-paragraph color="subdued">{blockedReason}</s-paragraph>
        )}
        {uploading && <s-spinner accessibilityLabel="Uploading photo"></s-spinner>}
        {photo && (
          <>
            <div style={{ maxWidth: 560 }}>
              <EllipseMarker
                imageUrl={photo.url}
                width={photo.width}
                height={photo.height}
                value={mark}
                onInput={setMark}
                label={`${copy.heading}: mark the piece`}
              />
            </div>
            <s-stack direction="inline" gap="small-300" alignItems="center">
              <s-button variant="primary" disabled={marker.state !== 'idle'} onClick={saveMark}>Save mark</s-button>
              {!photo.mark && <s-text color="subdued">Not marked yet.</s-text>}
            </s-stack>
          </>
        )}
      </s-stack>
    </s-section>
  )
}

function PreviewSection({ ready }) {
  const fetcher = useFetcher()
  const busy = fetcher.state !== 'idle'
  const preview = fetcher.data?.ok ? fetcher.data.preview : null
  return (
    <s-section heading="Preview">
      <s-stack direction="block" gap="base">
        <s-paragraph color="subdued">
          Draws a sample name the way shoppers will see it, so you can check where it lands on both photos.
        </s-paragraph>
        <ErrorBanner data={fetcher.data} />
        <s-button disabled={!ready || busy} {...(busy ? { loading: true } : {})} onClick={() => fetcher.submit({ intent: 'preview' }, { method: 'post' })}>
          Preview a sample design
        </s-button>
        {!ready && <s-text color="subdued">Finish the piece and both photos first.</s-text>}
        {preview && (
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <img src={preview.onModel} alt="Sample design, worn by the model" style={{ width: '100%', borderRadius: 8 }} />
            <img src={preview.closeUp} alt="Sample design close up" style={{ width: '100%', borderRadius: 8 }} />
          </s-grid>
        )}
      </s-stack>
    </s-section>
  )
}

function EnableSection({ enabled, ready, title }) {
  const fetcher = useFetcher()
  useResultToast(fetcher, (d) => (d.enabled ? `Custom engraving on for ${title}` : `Custom engraving off for ${title}`))
  const pending = fetcher.state !== 'idle'
  const on = pending && fetcher.formData ? fetcher.formData.get('enabled') === 'true' : enabled
  return (
    <s-section heading="Custom engraving for this product">
      <s-stack direction="block" gap="base">
        <ErrorBanner data={fetcher.data} />
        <s-stack direction="inline" gap="small-300" alignItems="center">
          <s-badge tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</s-badge>
          <s-button
            variant={on ? 'secondary' : 'primary'}
            disabled={pending || (!on && !ready)}
            onClick={() => fetcher.submit({ intent: 'set-enabled', enabled: String(!on) }, { method: 'post' })}
          >
            {on ? 'Turn off' : 'Turn on'}
          </s-button>
        </s-stack>
        {!ready && !on && <s-text color="subdued">Finish the setup above to turn it on.</s-text>}
      </s-stack>
    </s-section>
  )
}

export default function EngravingSetup() {
  const data = useLoaderData()
  if (data.notFound) {
    return (
      <s-page heading="Custom engraving">
        <s-section><s-paragraph>That product could not be found. <s-link href="/app">Back to Workspace</s-link></s-paragraph></s-section>
      </s-page>
    )
  }
  const { product, hasTemplate, piece, enabled, setup, photos } = data
  const blocked = !hasTemplate ? 'Save the piece first.' : enabled ? 'Turn engraving off below to change this photo.' : null
  return (
    <s-page heading={`Custom engraving: ${product.title}`}>
      <s-link slot="breadcrumb-actions" href="/app">Workspace</s-link>
      <PieceSection initial={piece} options={product.options} disabled={false} />
      <PhotoSection which="model" photo={photos.model} canUpload={!blocked} blockedReason={blocked} />
      <PhotoSection which="closeup" photo={photos.closeup} canUpload={!blocked} blockedReason={blocked} />
      <PreviewSection ready={setup === 'complete'} />
      <EnableSection enabled={enabled} ready={setup === 'complete'} title={product.title} />
    </s-page>
  )
}

export const headers = (headersArgs) => boundary.headers(headersArgs)
