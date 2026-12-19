/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import TopLevelAdminAction from './TopLevelAdminAction'

function formatDate(iso) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
}

/**
 * The half-price first-month plan (billing.server INTRO_PLAN_HANDLES) only
 * lasts INTRO_DAYS. The last week shows a reminder; after that try-on is
 * paused until the merchant picks a regular plan. Renders nothing otherwise.
 */
export default function IntroPlanBanner({ intro, pricingUrl }) {
  if (!intro || (!intro.ended && !intro.endingSoon)) return null
  const action = (
    <s-stack direction="inline" gap="small-200">
      <TopLevelAdminAction href={pricingUrl} variant="primary" accessibilityLabel="Choose a plan">
        Choose a plan
      </TopLevelAdminAction>
    </s-stack>
  )
  if (intro.ended) {
    return (
      <s-banner heading="Your half-price first month has ended" tone="warning">
        <s-stack direction="block" gap="small-200">
          <s-paragraph>
            Try-on is paused on your store. Choose a plan at the regular price to turn it back on. Your products and
            3D models are kept.
          </s-paragraph>
          {action}
        </s-stack>
      </s-banner>
    )
  }
  return (
    <s-banner heading={`Your half-price first month ends on ${formatDate(intro.endsAt)}`} tone="info">
      <s-stack direction="block" gap="small-200">
        <s-paragraph>
          To keep try-on live on your store after that, switch to the regular price of your plan before then.
        </s-paragraph>
        {action}
      </s-stack>
    </s-banner>
  )
}
