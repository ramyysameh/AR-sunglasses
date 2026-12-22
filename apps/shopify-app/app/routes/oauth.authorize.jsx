import prisma from '../db.server'
import {
  appOrigin,
  mcpResourceUrl,
  mcpEnabledFor,
  normalizeShop,
  parseAuthorizeRequest,
  redirectWith,
  shopifyAppConfig,
  shopifyAuthorizeUrl,
  signTicket,
  verifyTicket,
} from '../mcpAuth.server'
import { errorPage, escapeHtml, htmlPage } from '../mcpHttp.server'

// Step 1 of connecting an assistant: check the client's request, then ask which
// store. The request travels on through Shopify sign-in inside a signed ticket.
export const loader = async ({ request }) => {
  const url = new URL(request.url)
  const origin = appOrigin(request)
  let authRequest
  try {
    authRequest = await parseAuthorizeRequest(prisma, url.searchParams, { resourceUrl: mcpResourceUrl(origin) })
  } catch (error) {
    if (error?.redirectable) {
      const back = new URL(request.url).searchParams
      return Response.redirect(redirectWith(back.get('redirect_uri'), {
        error: error.code,
        error_description: error.message,
        state: back.get('state'),
      }), 302)
    }
    if (error?.code) return errorPage(error.message)
    console.error('mcp authorize failed', error)
    return errorPage('Something went wrong. Try again.', 500)
  }
  return shopForm(signTicket('authorize', authRequest), authRequest.clientName)
}

export const action = async ({ request }) => {
  const form = await request.formData()
  const authRequest = verifyTicket('authorize', form.get('ticket')?.toString())
  if (!authRequest) return errorPage('This sign-in link expired. Start again from your assistant.')
  const shop = normalizeShop(form.get('shop')?.toString())
  if (!shop) {
    return shopForm(form.get('ticket').toString(), authRequest.clientName, 'Enter your store address, like your-store.myshopify.com.')
  }
  if (!mcpEnabledFor(shop)) {
    return shopForm(form.get('ticket').toString(), authRequest.clientName,
      "AI assistant access isn't available for this store yet.")
  }
  const state = signTicket('shopify', { ...authRequest, shop })
  return Response.redirect(shopifyAuthorizeUrl({
    shop,
    apiKey: shopifyAppConfig().apiKey,
    scopes: shopifyAppConfig().scopes,
    redirectUri: `${appOrigin(request)}/oauth/shopify-callback`,
    state,
  }), 302)
}

function shopForm(ticket, clientName, error = null) {
  return htmlPage('Connect your store', `
    <h1>Connect ${escapeHtml(clientName)} to AR Try-on</h1>
    <p>Enter your Shopify store. You'll sign in with Shopify, then choose whether to allow access.</p>
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
    <form method="post">
      <input type="hidden" name="ticket" value="${escapeHtml(ticket)}">
      <label for="shop">Store address</label>
      <input id="shop" name="shop" placeholder="your-store.myshopify.com" autocomplete="off" autofocus required>
      <div class="row"><button class="primary" type="submit">Continue with Shopify</button></div>
    </form>
    <p class="muted">The store must have AR Try-on installed.</p>`, error ? 400 : 200)
}
