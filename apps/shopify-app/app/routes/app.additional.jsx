/* eslint-disable react/prop-types -- lightweight props, same as the other flows */
import { useFetcher, useLoaderData } from 'react-router'
import { embedActivationUrl, themeEditorUrl } from '../adminLinks.server.js'
import { authenticate } from '../shopify.server.js'
import prisma from '../db.server.js'
import { listGrants, mcpEnabledFor, revokeGrant } from '../mcpAuth.server.js'
import { mcpPlanActive, NO_PLAN_MESSAGE, pricingUrlFor } from '../mcpPlan.server.js'
import TopLevelAdminAction from '../components/TopLevelAdminAction.jsx'

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request)
  const assistantsEnabled = mcpEnabledFor(session.shop)
  const planActive = assistantsEnabled && await mcpPlanActive({ db: prisma, shop: session.shop, admin })
  let assistants = []
  if (assistantsEnabled) {
    try {
      assistants = (await listGrants(prisma, session.shop)).map((g) => ({
        id: g.id,
        name: g.clientName,
        connectedAt: g.createdAt,
        lastUsedAt: g.lastUsedAt,
      }))
    } catch (error) {
      console.error('connected assistants read failed', error)
    }
  }
  return {
    themeEditorUrl: themeEditorUrl(session.shop),
    embedUrl: embedActivationUrl(session.shop),
    assistantsEnabled,
    assistants,
    planActive,
    noPlanMessage: NO_PLAN_MESSAGE,
    pricingUrl: pricingUrlFor(session.shop),
    mcpUrl: `${new URL(request.url).origin}/mcp`,
  }
}

// Disconnect one AI assistant (merchant MCP server, spec 2026-12-22).
export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request)
  const form = await request.formData()
  if (form.get('intent') !== 'disconnect-assistant') return { error: 'Unknown action.' }
  const done = await revokeGrant(prisma, session.shop, form.get('grantId')?.toString())
  return done ? { disconnected: true } : { error: 'That assistant is already disconnected.' }
}

const formatDate = (value) => (value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Never')

function ConnectedAssistants({ assistants, mcpUrl, planActive, noPlanMessage, pricingUrl }) {
  const fetcher = useFetcher()
  const busyId = fetcher.state !== 'idle' ? fetcher.formData?.get('grantId') : null
  return (
    <s-section heading="AI assistants">
      {!planActive && (
        <s-banner tone="warning">
          {noPlanMessage}{' '}
          {/* Plain top-level link: the pricing page can't open inside the app (see app.jsx). */}
          <a href={pricingUrl} target="_top">Choose a plan</a>
        </s-banner>
      )}
      <s-paragraph>
        Connect Claude, ChatGPT or another assistant that supports MCP to manage try-on by chat.
        Add this server address in the assistant&apos;s connector settings, then sign in with Shopify:
      </s-paragraph>
      <s-paragraph><s-text type="strong">{mcpUrl}</s-text></s-paragraph>
      {fetcher.data?.error && <s-banner tone="critical">{fetcher.data.error}</s-banner>}
      {assistants.length === 0 ? (
        <s-paragraph>No assistants are connected.</s-paragraph>
      ) : (
        <s-stack gap="base">
          {assistants.map((a) => (
            <s-stack key={a.id} direction="inline" gap="base" alignItems="center" justifyContent="space-between">
              <s-text>
                {a.name} · connected {formatDate(a.connectedAt)} · last used {formatDate(a.lastUsedAt)}
              </s-text>
              <s-button
                variant="secondary"
                tone="critical"
                loading={busyId === a.id || undefined}
                onClick={() => fetcher.submit({ intent: 'disconnect-assistant', grantId: a.id }, { method: 'POST' })}
              >
                Disconnect
              </s-button>
            </s-stack>
          ))}
        </s-stack>
      )}
    </s-section>
  )
}

export default function HelpPage() {
  const { themeEditorUrl, embedUrl, assistantsEnabled, assistants, mcpUrl, planActive, noPlanMessage, pricingUrl } = useLoaderData()

  return (
    <s-page heading="Help">
      <s-section heading="New here?">
        <s-paragraph><s-link href="/app/tutorial">Follow the tutorial</s-link></s-paragraph>
      </s-section>

      <s-section heading="Fit is too small or too large">
        <s-paragraph>
          Open the theme editor, open App embeds, select AR Try-on (or the AR
          Try-On block if you placed it), and adjust Glasses size. Start at 1,
          then preview the product.
        </s-paragraph>
        <TopLevelAdminAction
          href={embedUrl}
          accessibilityLabel="Open theme editor to adjust glasses size"
        >
          Open theme editor
        </TopLevelAdminAction>
      </s-section>

      <s-section heading="Try on button is missing">
        <s-paragraph>
          Save a model for the product (or add try-on to it in <s-link href="/app">Workspace</s-link>),
          then turn on try-on in your store: it adds the button to every product with a model.
          In the theme editor, click Save.
        </s-paragraph>
        <TopLevelAdminAction
          href={embedUrl}
          accessibilityLabel="Turn on try-on in the theme editor"
        >
          Turn on try-on
        </TopLevelAdminAction>
        <s-paragraph>
          Want the button somewhere specific? Place the AR Try-On block on your product template instead.
        </s-paragraph>
        <TopLevelAdminAction
          href={themeEditorUrl}
          accessibilityLabel="Place the button yourself in the theme editor"
          variant="tertiary"
        >
          Place the button yourself
        </TopLevelAdminAction>
      </s-section>

      <s-section heading="Camera is blocked">
        <s-paragraph>
          Ask the shopper to allow camera access for your store in their browser
          settings, then reload the product page.
        </s-paragraph>
        <s-paragraph>
          Face tracking runs in the shopper&apos;s browser. No photo or video is
          uploaded or stored. Read the <s-link href="/privacy" target="_blank">privacy policy</s-link>.
        </s-paragraph>
      </s-section>

      <s-section heading="Model won't upload">
        <s-paragraph>
          Use a .glb file no larger than 25 MB. If the upload finishes with a
          Needs fit review status instead of Ready, open it on the Models page and
          use Review fit to check its scale. Once it looks right, choose Mark as
          reviewed.
        </s-paragraph>
        <s-paragraph>
          <s-link href="/app/models">Open Models</s-link>
        </s-paragraph>
      </s-section>

      {assistantsEnabled && <ConnectedAssistants assistants={assistants} mcpUrl={mcpUrl} planActive={planActive} noPlanMessage={noPlanMessage} pricingUrl={pricingUrl} />}

      <s-section slot="aside" heading="Still need help?">
        <s-paragraph>
          <s-link href="mailto:zendolabs@gmail.com">Contact support</s-link>
        </s-paragraph>
      </s-section>
    </s-page>
  )
}
