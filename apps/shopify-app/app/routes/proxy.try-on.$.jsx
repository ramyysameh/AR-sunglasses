import { authenticate } from '../shopify.server'

// TEMPORARY SPIKE: checks that the Shopify app proxy (/apps/try-on/*) reaches
// stores that installed long ago. Replaced by the real shopper try-on page.
export const loader = async ({ request }) => {
  let proxy
  try {
    proxy = await authenticate.public.appProxy(request)
  } catch {
    return new Response('Unauthorized', { status: 401 })
  }
  if (!proxy?.session) return new Response('Unauthorized', { status: 401 })

  const url = new URL(request.url)
  // Temporary: record which signals arrive from a chat link. Remove after the spike.
  console.log(
    `proxy-spike: ${JSON.stringify({
      utm_source: url.searchParams.get('utm_source'),
      referer: request.headers.get('referer'),
    })}`,
  )

  if (url.searchParams.get('redirect') === '1') {
    return new Response(null, { status: 302, headers: { Location: '/products/does-not-exist' } })
  }

  return new Response('<p>AR Try-on proxy ok {{ shop.name }}</p>', {
    status: 200,
    headers: { 'Content-Type': 'application/liquid' },
  })
}
