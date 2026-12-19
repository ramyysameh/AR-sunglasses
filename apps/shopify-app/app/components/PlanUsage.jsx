/* eslint-disable react/prop-types -- loader-shaped data, same as the other workspace panels */
import TopLevelAdminAction from './TopLevelAdminAction'

// Mirrors billing.server's PREVIEW_PLAN (that module is server-only).
const PREVIEW_PLAN = 'Preview'

// Same plain-anchor fallback as SetupSteps: a raw <a target="_top"> still
// navigates if the s-button/App Bridge path does not.
const SECONDARY_LINK = {
  display: 'inline-flex', alignItems: 'center', padding: '6px 12px', borderRadius: '8px',
  border: '1px solid #8a8a8a', color: '#303030', background: '#fff', fontWeight: 550,
  fontSize: '13px', textDecoration: 'none',
}

/**
 * How full the meter is, 0-100. Clamped at both ends: `used` can exceed `limit`
 * when a plan is downgraded while mappings already exist, and a bar wider than
 * its track renders as overflow rather than "full".
 * @param {{used: number, limit: number}} usage
 */
export function usagePercent({ used, limit }) {
  if (!Number.isFinite(limit) || limit <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)))
}

/**
 * One line about AI-generated models, shown when the feature is on for the shop.
 * @param {{allowance: number|null, used: number, unlimited: boolean}} aiModels
 */
export function aiModelsLine({ allowance, used, unlimited }) {
  const models = `${used} AI ${used === 1 ? 'model' : 'models'}`
  if (unlimited) return `${models} created`
  // used can exceed allowance for shops that saved paid models before the cap.
  return `${Math.min(used, allowance)} / ${allowance} AI models used`
}

/**
 * Plan name, product meter and upgrade action.
 *
 * Unlimited plans (Pro, and owner-comped shops, which planUsage resolves to Pro)
 * get no meter and no upgrade button: a bar against Infinity measures nothing and
 * there is no higher plan to move to. They still get the plan name and a count,
 * so the panel never reads as missing.
 * @param {{usage: {planName: string|null, used: number, limit: number, unlimited: boolean, atLimit: boolean, pricingUrl: string|null}}} props
 */
export default function PlanUsage({ usage, aiModels = null, freeModelUsed = false }) {
  if (!usage) return null

  const planName = usage.planName ?? 'No plan'

  // No subscription: the shop is trying the app on the Preview tier. A product
  // meter against a limit of 1 says nothing useful here; say what they have.
  if (usage.planName === PREVIEW_PLAN) {
    return (
      <s-section accessibilityLabel="Plan usage">
        <s-stack direction="block" gap="small-200">
          <div className="workspace-plan-head">
            <s-stack direction="block" gap="small-200">
              <s-text type="strong">Free preview</s-text>
              <s-text color="subdued">
                {freeModelUsed
                  ? 'Your free 3D model is used. Choose a plan to create more models.'
                  : 'Your first 3D model is free.'}
              </s-text>
            </s-stack>
            {usage.pricingUrl && (
              <s-stack direction="inline" gap="small-200" alignItems="center">
                <TopLevelAdminAction href={usage.pricingUrl} accessibilityLabel="Choose a plan" variant="secondary">
                  Choose a plan
                </TopLevelAdminAction>
                <a href={usage.pricingUrl} target="_top" style={SECONDARY_LINK}>Open plans</a>
              </s-stack>
            )}
          </div>
        </s-stack>
      </s-section>
    )
  }

  if (usage.unlimited) {
    return (
      <s-section accessibilityLabel="Plan usage">
        <s-stack direction="block" gap="small-200">
          <s-text type="strong">{planName}</s-text>
          <s-text color="subdued">
            {usage.used} {usage.used === 1 ? 'product' : 'products'} using try-on
          </s-text>
          {aiModels && <s-text color="subdued">{aiModelsLine(aiModels)}</s-text>}
        </s-stack>
      </s-section>
    )
  }

  const remaining = Math.max(0, usage.limit - usage.used)

  return (
    <s-section accessibilityLabel="Plan usage">
      <s-stack direction="block" gap="base">
        <div className="workspace-plan-head">
          <s-stack direction="block" gap="small-200">
            <s-text type="strong">{planName}</s-text>
            <s-text color="subdued">
              {usage.used} / {usage.limit} products
            </s-text>
          </s-stack>
          {usage.pricingUrl && (
            <TopLevelAdminAction
              href={usage.pricingUrl}
              accessibilityLabel="Upgrade plan"
              variant="secondary"
            >
              Upgrade plan
            </TopLevelAdminAction>
          )}
        </div>
        <div
          className="workspace-plan-track"
          role="progressbar"
          aria-label={`${usage.used} of ${usage.limit} products used`}
          aria-valuemin={0}
          aria-valuemax={usage.limit}
          aria-valuenow={Math.min(usage.used, usage.limit)}
        >
          <div
            className={usage.atLimit ? 'workspace-plan-fill is-full' : 'workspace-plan-fill'}
            style={{ width: `${usagePercent(usage)}%` }}
          />
        </div>
        <s-text color="subdued">
          {remaining > 0
            ? `${remaining} ${remaining === 1 ? 'product' : 'products'} remaining`
            : 'Upgrade to add more products'}
        </s-text>
        {aiModels && <s-text color="subdued">{aiModelsLine(aiModels)}</s-text>}
      </s-stack>
    </s-section>
  )
}
