import { useState } from 'react'
import { data as withInit, isRouteErrorResponse, useLoaderData, useRouteError } from 'react-router'
import db from '../db.server'
import { isCrawler } from '../dailyCounts.server'
import { loadTryonPage } from '../tryonPage.server'

// Public shopper page: one link per try-on product that opens the live camera
// try-on. No Shopify auth, no app proxy, no extra scope. See
// docs/superpowers/specs/2026-12-22-shopper-tryon-link-design.md.

const CREDIT_URL = 'https://apps.shopify.com/ar-try-on?utm_source=shopper-tryon&utm_medium=credit'
const NO_STORE = { 'Cache-Control': 'private, no-store' }
const UNAVAILABLE_HEADING = "Try-on isn't available right now"

export const loader = async ({ request, params }) => {
  const url = new URL(request.url)
  const data = await loadTryonPage({
    db,
    store: params.store,
    handle: params.handle,
    searchParams: url.searchParams,
    referer: request.headers.get('referer'),
    crawler: isCrawler(request),
    now: new Date(),
  })
  if (data.status === 404) throw new Response('Not found', { status: 404 })
  return withInit(data, { headers: NO_STORE })
}

export const headers = () => NO_STORE

export function meta({ data }) {
  if (!data) return [{ title: 'Page not found' }]
  if (data.kind !== 'tryon') return [{ title: UNAVAILABLE_HEADING }, { name: 'robots', content: 'noindex' }]
  return [
    { title: `Try on ${data.title} | ${data.storeName}` },
    { name: 'description', content: `See ${data.title} on your own face with your camera, then buy it at ${data.storeName}.` },
    { tagName: 'link', rel: 'canonical', href: data.onlineStoreUrl },
  ]
}

// JSON.stringify output with every "<" escaped so a product title can never
// close the script element.
function jsonLd(data) {
  const node = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: data.title,
    ...(data.imageUrl ? { image: data.imageUrl } : {}),
    url: data.onlineStoreUrl,
    potentialAction: {
      '@type': 'ViewAction',
      name: 'Virtual try-on with your camera',
      description: 'See this frame on your own face, live, in the browser. No app needed.',
      target: data.pageUrl,
      provider: { '@type': 'Organization', name: 'AR Try-on by Zendo Labs', url: 'https://zendolabs.org/ar-try-on/' },
    },
  }
  return JSON.stringify(node).replace(/</g, '\\u003c')
}

const STYLE = `
.tp{box-sizing:border-box;margin:0 auto;max-width:720px;padding:16px;font:16px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111}
.tp *{box-sizing:border-box}
.tp h1{font-size:1.25rem;margin:0 0 12px}
.tp-frame{width:100%;height:70vh;min-height:420px;border:0;border-radius:12px;background:#f2f2f2;display:block}
.tp-poster{display:block;width:100%;max-height:200px;object-fit:contain;margin:0 0 12px;border-radius:12px;background:#f7f7f7}
.tp-row{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0;align-items:center}
.tp select{flex:1 1 160px;min-height:44px;padding:0 10px;font:inherit;border:1px solid #bbb;border-radius:8px;background:#fff}
.tp-btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:8px;font:inherit;font-weight:600;text-decoration:none;flex:1 1 160px;text-align:center}
.tp-buy{background:#111;color:#fff}
.tp-view{border:1px solid #111;color:#111;background:#fff}
.tp-credit{margin:16px 0 0;font-size:.8rem;color:#666;text-align:center}
.tp-credit a{color:inherit}
`

export default function TryPage() {
  const data = useLoaderData()
  const variants = data.kind === 'tryon' ? data.variants : []
  const [variantId, setVariantId] = useState(variants[0]?.numericId ?? '')

  if (data.kind !== 'tryon') {
    return (
      <main className="tp">
        <style>{STYLE}</style>
        <h1>{UNAVAILABLE_HEADING}</h1>
        <div className="tp-row">
          <a className="tp-btn tp-view" href={data.linkUrl}>
            {data.storeName ? `View this product at ${data.storeName}` : 'View this product'}
          </a>
        </div>
        <p className="tp-credit">
          <a href={CREDIT_URL}>Virtual try-on by AR Try-on</a>
        </p>
      </main>
    )
  }

  const src = `/tryon/index.html?shop=${encodeURIComponent(data.shop)}&productId=${encodeURIComponent(data.productGid)}&gscale=${encodeURIComponent(String(data.size))}&src=page`
  const buyId = variants.some((v) => v.numericId === variantId) ? variantId : variants[0]?.numericId

  return (
    <main className="tp">
      <style>{STYLE}</style>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(data) }} />
      <h1>{`Try on ${data.title} from ${data.storeName}`}</h1>
      {data.imageUrl && <img className="tp-poster" src={data.imageUrl} alt={data.imageAlt || data.title} />}
      <iframe className="tp-frame" title={`Try on ${data.title}`} src={src} allow="camera; fullscreen; web-share" />
      <div className="tp-row">
        {variants.length > 1 && (
          <select aria-label="Choose a variant" value={variantId} onChange={(e) => setVariantId(e.target.value)}>
            {variants.map((v) => (
              <option key={v.id} value={v.numericId}>
                {v.title}
              </option>
            ))}
          </select>
        )}
        {buyId && (
          <a className="tp-btn tp-buy" href={`${data.cartBase}/cart/${buyId}:1`}>
            {`Buy at ${data.storeName}`}
          </a>
        )}
        <a className="tp-btn tp-view" href={data.onlineStoreUrl}>
          View product
        </a>
      </div>
      <p className="tp-credit">
        <a href={CREDIT_URL}>Virtual try-on by AR Try-on</a>
      </p>
    </main>
  )
}

export function ErrorBoundary() {
  const error = useRouteError()
  const notFound = isRouteErrorResponse(error) && error.status === 404
  return (
    <main className="tp">
      <style>{STYLE}</style>
      <h1>{notFound ? 'Page not found' : 'Something went wrong'}</h1>
      <p className="tp-credit">
        <a href={CREDIT_URL}>Virtual try-on by AR Try-on</a>
      </p>
    </main>
  )
}
