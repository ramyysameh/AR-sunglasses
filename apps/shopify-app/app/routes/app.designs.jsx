/* eslint-disable react/prop-types -- loader-shaped data, same as the other admin pages */
import { boundary } from '@shopify/shopify-app-react-router/server'
import { useAppBridge } from '@shopify/app-bridge-react'
import { useEffect, useRef, useState } from 'react'
import { redirect, useFetcher, useLoaderData, useSearchParams } from 'react-router'
import { authenticate } from '../shopify.server'
import db from '../db.server'
import { engraveEnabled } from '../engraveGate.server'
import { deleteDesign, listDesigns, presignDesignFile, setDesignFlags } from '../engraveStore.server'

// Custom designs: the shoppers' engraving designs that reached a cart (in_cart)
// or were marked done, for this shop only, with the workshop link (/d/<token>,
// on this app's host, no sign-in) and Mark done / Keep / Delete.

const THUMB_SECONDS = 600
const PAGE_SIZE = 50

const TITLES_QUERY = `#graphql
  query EngraveDesignProducts($ids: [ID!]!) {
    nodes(ids: $ids) { ... on Product { id title } }
  }`

function appOrigin(request) {
  // eslint-disable-next-line no-undef
  const configured = process.env.SHOPIFY_APP_URL
  return (configured || new URL(request.url).origin).replace(/\/+$/, '')
}

async function productTitles(admin, ids) {
  if (!ids.length) return new Map()
  try {
    const res = await admin.graphql(TITLES_QUERY, { variables: { ids } })
    const body = await res.json()
    return new Map((body?.data?.nodes ?? []).filter(Boolean).map((n) => [n.id, n.title]))
  } catch (error) {
    console.error('designs: product titles failed', error)
    return new Map()
  }
}

const faceSummary = (face) => {
  if (!face || face.kind === 'blank') return 'Blank'
  if (face.kind === 'photo') return face.photoKind === 'logo' ? 'Logo (photo)' : 'Portrait (photo)'
  return face.text ? `Text: ${face.text}` : 'Text'
}

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const shop = session.shop
  if (!engraveEnabled(shop)) return redirect('/app')
  const q = (new URL(request.url).searchParams.get('q') ?? '').trim().slice(0, 20)
  const rows = await listDesigns(db, { shop, q: q || undefined, take: PAGE_SIZE })
  const origin = appOrigin(request)
  const titles = await productTitles(admin, [...new Set(rows.map((r) => r.productId))])
  const designs = await Promise.all(
    rows.map(async (row) => {
      let thumbnailUrl = null
      try {
        thumbnailUrl = await presignDesignFile({ shop, id: row.id, name: 'preview-front.jpg', expiresIn: THUMB_SECONDS })
      } catch (error) {
        console.error('designs: thumbnail link failed', row.id, error?.message)
      }
      return {
        id: row.id,
        code: row.code,
        status: row.status,
        keep: Boolean(row.keep),
        productTitle: titles.get(row.productId) ?? null,
        front: faceSummary(row.front),
        back: faceSummary(row.back),
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
        inCartAt: row.inCartAt instanceof Date ? row.inCartAt.toISOString() : (row.inCartAt ?? null),
        thumbnailUrl,
        downloadUrl: `${origin}/d/${row.token}`,
      }
    }),
  )
  return { designs, q, more: rows.length === PAGE_SIZE }
}

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request)
  const shop = session.shop
  if (!engraveEnabled(shop)) return redirect('/app')
  const form = await request.formData()
  const intent = String(form.get('intent') ?? '')
  const id = String(form.get('id') ?? '')
  try {
    let ok
    if (intent === 'mark-done') ok = await setDesignFlags(db, { shop, id, status: 'done' })
    else if (intent === 'mark-in-cart') ok = await setDesignFlags(db, { shop, id, status: 'in_cart' })
    else if (intent === 'keep') ok = await setDesignFlags(db, { shop, id, keep: form.get('keep') === 'true' })
    else if (intent === 'delete') ok = await deleteDesign(db, { shop, id })
    else return { ok: false, id, intent, error: 'Something went wrong. Reload the page and try again.' }
    return ok ? { ok: true, id, intent } : { ok: false, id, intent, error: 'That design could not be found. Reload the page.' }
  } catch (error) {
    console.error('designs: action failed', intent, id, error)
    return { ok: false, id, intent, error: 'Something went wrong. Try again.' }
  }
}

const DONE_TOAST = { 'mark-done': 'Marked done', 'mark-in-cart': 'Moved back to to-do', keep: 'Saved', delete: 'Design deleted' }

function DesignRow({ design }) {
  const fetcher = useFetcher()
  const shopify = useAppBridge()
  const seen = useRef(null)
  const [confirming, setConfirming] = useState(false)
  const pending = fetcher.state !== 'idle'
  const result = fetcher.data

  useEffect(() => {
    if (!result || seen.current === result) return
    seen.current = result
    if (result.ok) shopify.toast.show(DONE_TOAST[result.intent] ?? 'Saved')
  }, [result, shopify])

  const send = (fields) => fetcher.submit({ id: design.id, ...fields }, { method: 'post' })
  const when = design.inCartAt ?? design.createdAt

  return (
    <s-table-row>
      <s-table-cell>
        <s-stack direction="inline" gap="small-300" alignItems="center">
          {design.thumbnailUrl
            ? <s-thumbnail src={design.thumbnailUrl} alt={`Design ${design.code}`} size="small"></s-thumbnail>
            : <div className="workspace-product-placeholder" role="img" aria-label="No preview"></div>}
          <s-stack direction="block" gap="small-500">
            <s-text type="strong">{design.code}</s-text>
            <s-text color="subdued">{design.productTitle ?? 'Product'}</s-text>
          </s-stack>
        </s-stack>
      </s-table-cell>
      <s-table-cell>
        <s-stack direction="block" gap="small-500">
          <s-text>Front: {design.front}</s-text>
          <s-text>Back: {design.back}</s-text>
        </s-stack>
      </s-table-cell>
      <s-table-cell>
        <s-stack direction="block" gap="small-500">
          <s-badge tone={design.status === 'done' ? 'success' : 'info'}>{design.status === 'done' ? 'Done' : 'In cart'}</s-badge>
          {design.keep && <s-text color="subdued">Kept</s-text>}
          {when && <s-text color="subdued">{new Date(when).toLocaleDateString()}</s-text>}
        </s-stack>
      </s-table-cell>
      <s-table-cell>
        <s-stack direction="block" gap="small-300">
          {/* A plain link: the workshop page is outside the admin and opens in a new tab. */}
          <a href={design.downloadUrl} target="_blank" rel="noopener noreferrer">Download files</a>
          {result && !result.ok && <s-text tone="critical">{result.error}</s-text>}
          {confirming ? (
            <s-stack direction="inline" gap="small-300">
              <s-text>Delete this design and its files for good?</s-text>
              <s-button tone="critical" variant="primary" disabled={pending} onClick={() => send({ intent: 'delete' })}>
                Delete
              </s-button>
              <s-button variant="tertiary" onClick={() => setConfirming(false)}>Cancel</s-button>
            </s-stack>
          ) : (
            <s-stack direction="inline" gap="small-300">
              {design.status === 'done'
                ? <s-button variant="secondary" disabled={pending} onClick={() => send({ intent: 'mark-in-cart' })}>Not done</s-button>
                : <s-button variant="primary" disabled={pending} onClick={() => send({ intent: 'mark-done' })}>Mark done</s-button>}
              <s-button
                variant="secondary"
                disabled={pending}
                accessibilityLabel={design.keep ? `Stop keeping ${design.code}` : `Keep ${design.code} forever`}
                onClick={() => send({ intent: 'keep', keep: String(!design.keep) })}
              >
                {design.keep ? 'Stop keeping' : 'Keep'}
              </s-button>
              <s-button variant="tertiary" tone="critical" disabled={pending} onClick={() => setConfirming(true)}>Delete</s-button>
            </s-stack>
          )}
        </s-stack>
      </s-table-cell>
    </s-table-row>
  )
}

export default function CustomDesigns() {
  const { designs, q, more } = useLoaderData()
  const [, setSearchParams] = useSearchParams()
  const [query, setQuery] = useState(q)
  const search = () => setSearchParams(query.trim() ? { q: query.trim() } : {})

  return (
    <s-page heading="Custom designs">
      <s-section padding="none">
        <s-box padding="base">
          <s-stack direction="block" gap="small-300">
            <s-paragraph>
              Shoppers&apos; engraving designs that were added to a cart. The code is on the order line; open
              &quot;Download files&quot; for the real-size files. Designs are deleted 180 days after they reach the
              cart unless you keep them.
            </s-paragraph>
            <s-stack direction="inline" gap="small-300" alignItems="end">
              <s-search-field
                label="Search by code"
                labelAccessibilityVisibility="exclusive"
                placeholder="Search by code, e.g. LU-7KQ2M"
                value={query}
                // onInput, not onChange: React 18 never dispatches `change` to a custom element.
                onInput={(event) => setQuery(event.currentTarget.value)}
              ></s-search-field>
              <s-button onClick={search}>Search</s-button>
            </s-stack>
          </s-stack>
        </s-box>
        {designs.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>{q ? `No designs match “${q}”.` : 'No designs have reached a cart yet.'}</s-paragraph>
          </s-box>
        ) : (
          <s-table variant="auto">
            <s-table-header-row>
              <s-table-header listSlot="primary">Design</s-table-header>
              <s-table-header>Engraving</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {designs.map((design) => <DesignRow key={design.id} design={design} />)}
            </s-table-body>
          </s-table>
        )}
        {more && (
          <s-box padding="base">
            <s-paragraph color="subdued">Showing the newest {designs.length}. Search by code to find an older one.</s-paragraph>
          </s-box>
        )}
      </s-section>
    </s-page>
  )
}

export const headers = (headersArgs) => boundary.headers(headersArgs)
