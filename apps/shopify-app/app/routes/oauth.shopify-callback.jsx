import prisma from '../db.server'
import { unauthenticated } from '../shopify.server'
import { shopifyAppConfig, signTicket, validShopifyHmac, verifyTicket } from '../mcpAuth.server'
import { errorPage, escapeHtml, htmlPage } from '../mcpHttp.server'
import { mcpPlanActive, NO_PLAN_MESSAGE, pricingUrlFor } from '../mcpPlan.server'

// Step 2: Shopify sends the merchant back here after they sign in. The code
// exchange proves they are a staff member of that store; the app's offline
// session proves the store has AR Try-on installed. The per-user Shopify token
// itself is not kept. AI assistants come with an active plan, checked once the
// person is confirmed as staff of the store, so only they see its plan status.
export const loader = async ({ request }) => {
  const params = new URL(request.url).searchParams
  if (!validShopifyHmac(params)) return errorPage("Shopify's sign-in response couldn't be verified.")
  const pending = verifyTicket('shopify', params.get('state'))
  if (!pending) return errorPage('This sign-in link expired. Start again from your assistant.')
  const shop = params.get('shop')
  if (shop !== pending.shop) return errorPage('You signed in to a different store than the one you entered.')

  const installed = await prisma.session.findFirst({
    where: { shop, isOnline: false },
    select: { id: true },
  })
  if (!installed) return errorPage('AR Try-on is not installed on this store. Install it from the Shopify App Store first.')

  let user
  try {
    user = await exchangeShopifyCode(shop, params.get('code'))
  } catch (error) {
    console.error('mcp: Shopify code exchange failed', error)
    return errorPage("Shopify didn't confirm your sign-in. Try again.", 502)
  }

  let admin
  try {
    ({ admin } = await unauthenticated.admin(shop))
  } catch (error) {
    console.error('mcp: no admin client for', shop, error)
  }
  if (!(await mcpPlanActive({ db: prisma, shop, admin }))) return noPlanPage(shop)

  const consent = signTicket('consent', { ...pending, userId: String(user.id), userName: user.name })
  return htmlPage('Allow access', `
    <h1>Allow ${escapeHtml(pending.clientName)} to use AR Try-on?</h1>
    <p>Store: <strong>${escapeHtml(shop)}</strong>${user.name ? `<br>Signed in as ${escapeHtml(user.name)}` : ''}</p>
    <p>It will be able to:</p>
    <ul>
      <li>See your try-on products, 3D models, plan and usage</li>
      <li>Add, change or remove try-on on products</li>
      <li>Create AI 3D models from product photos. These count toward your plan's AI models.</li>
    </ul>
    <p class="muted">It can't change your plan or billing. You can disconnect it any time from AR Try-on's Help page.</p>
    <p class="muted">After you allow, you'll go back to <strong>${escapeHtml(redirectHost(pending.redirectUri))}</strong>. Only allow if that is the assistant you're connecting.</p>
    <form method="post" action="/oauth/consent">
      <input type="hidden" name="ticket" value="${escapeHtml(consent)}">
      <div class="row">
        <button class="secondary" type="submit" name="decision" value="deny">Cancel</button>
        <button class="primary" type="submit" name="decision" value="allow">Allow</button>
      </div>
    </form>`)
}

function noPlanPage(shop) {
  return htmlPage('Choose a plan', `
    <h1>Choose a plan to connect your assistant</h1>
    <p class="error">${escapeHtml(NO_PLAN_MESSAGE)}</p>
    <p><a href="${escapeHtml(pricingUrlFor(shop))}" target="_blank" rel="noopener">See AR Try-on plans</a></p>
    <p class="muted">After you choose a plan, start the connection again from your assistant.</p>`, 402)
}

// Where the code goes, shown so a merchant can spot a look-alike client: the
// name on this page is whatever the client registered with.
function redirectHost(uri) {
  try {
    const url = new URL(uri)
    return url.host || `${url.protocol}//`
  } catch {
    return uri
  }
}

async function exchangeShopifyCode(shop, code) {
  if (!code) throw new Error('missing code')
  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: shopifyAppConfig().apiKey,
      client_secret: shopifyAppConfig().apiSecret,
      code,
    }),
  })
  if (!response.ok) throw new Error(`access_token ${response.status}`)
  const body = await response.json()
  const user = body?.associated_user
  if (!user?.id) throw new Error('no associated user (not an online token)')
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.email || ''
  return { id: user.id, name }
}
