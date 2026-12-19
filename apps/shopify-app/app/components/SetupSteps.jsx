/* eslint-disable react/prop-types -- loader-shaped data */
import TopLevelAdminAction from './TopLevelAdminAction'

// A plain anchor so the storefront opens in a new tab (not the admin's top
// frame), styled like Polaris' secondary button.
const SECONDARY_LINK = {
  display: 'inline-flex', alignItems: 'center', padding: '6px 12px', borderRadius: '8px',
  border: '1px solid #8a8a8a', color: '#303030', background: '#fff', fontWeight: 550,
  fontSize: '13px', textDecoration: 'none',
}

const MARK = { done: '✓', current: '', upcoming: '' }

function StepHeader({ index, step }) {
  const done = step.state === 'done'
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <span
        aria-hidden="true"
        style={{
          width: '24px', height: '24px', borderRadius: '50%', display: 'inline-grid', placeItems: 'center',
          fontSize: '13px', fontWeight: 650,
          background: done ? '#29845a' : step.state === 'current' ? '#303030' : '#e3e3e3',
          color: done || step.state === 'current' ? '#fff' : '#616161',
        }}
      >
        {MARK[step.state] || index + 1}
      </span>
      <s-text type="strong" {...(step.state === 'current' ? { 'aria-current': 'step' } : {})}>{step.title}</s-text>
      {done && <s-badge tone="success">Done</s-badge>}
    </s-stack>
  )
}

// The plain anchor beside the plans button: App Bridge only intercepts
// navigation from Polaris s-* components, so a target="_top" anchor is the
// break-out that still works if the button misbehaves (see app.jsx's note).
function UnpaidSetupSteps({ setup, pricingUrl, freeModelUsed, aiEnabled, onUploadModel }) {
  const byId = Object.fromEntries(setup.steps.map((step) => [step.id, step]))
  const makingModel = byId.pick.state === 'current' || byId.create.state === 'current'
  return (
    <s-section heading="Get try-on live in 4 steps">
      <s-stack direction="block" gap="base">
        {setup.steps.map((step, index) => (
          <s-stack key={step.id} direction="block" gap="small-200">
            <StepHeader index={index} step={step} />
            {step.id === 'create' && makingModel && (
              <s-stack direction="block" gap="small-200">
                <s-paragraph>
                  {freeModelUsed
                    ? 'Your free 3D model is used. Choose a plan to create more models. You can still upload your own .glb model.'
                    : `Your first 3D model is free. ${aiEnabled
                      ? 'Use Create with AI below to build it from your product photos.'
                      : 'Upload a 3D model of your frame to get started.'}`}
                </s-paragraph>
                <s-stack direction="inline">
                  <s-button variant={aiEnabled ? 'tertiary' : 'primary'} onClick={onUploadModel}>Upload a .glb model</s-button>
                </s-stack>
              </s-stack>
            )}
            {step.id === 'try' && step.state === 'current' && (
              <s-stack direction="block" gap="small-200">
                <s-paragraph>
                  Add try-on to your product with your model, then preview it on your own face.
                </s-paragraph>
                <s-stack direction="inline">
                  <s-button variant="primary" onClick={onUploadModel}>Add try-on</s-button>
                </s-stack>
              </s-stack>
            )}
            {step.id === 'plan' && step.state === 'current' && (
              <s-stack direction="block" gap="small-200">
                <s-paragraph>Shoppers see try-on on your store once you have a plan.</s-paragraph>
                {pricingUrl && (
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    <TopLevelAdminAction href={pricingUrl} variant="primary" accessibilityLabel="Choose a plan">
                      Choose a plan
                    </TopLevelAdminAction>
                    <a href={pricingUrl} target="_top" style={SECONDARY_LINK}>Open plans</a>
                  </s-stack>
                )}
              </s-stack>
            )}
          </s-stack>
        ))}
      </s-stack>
    </s-section>
  )
}

/**
 * The home page's guided setup: create models -> review and save -> turn try-on
 * on in the store. The Create with AI panel is NOT rendered here: it lives on
 * the page itself so it stays mounted (and keeps any in-flight bulk run) after
 * the first save moves setup past step 1. Hidden once all three are done.
 */
export default function SetupSteps({ setup, embedUrl, storefrontUrl, pricingUrl = null, freeModelUsed = false, aiEnabled, onUploadModel, onCheckAgain }) {
  if (!setup || setup.done) return null
  // An unpaid shop's setup has a "plan" step instead of "turn on try-on".
  if (setup.steps.some((step) => step.id === 'plan')) {
    return <UnpaidSetupSteps setup={setup} pricingUrl={pricingUrl} freeModelUsed={freeModelUsed} aiEnabled={aiEnabled} onUploadModel={onUploadModel} />
  }
  const [create, save, turnOn] = setup.steps
  const creating = create.state === 'current' || save.state === 'current'
  return (
    <s-section heading="Get try-on live in 3 steps">
      <s-stack direction="block" gap="base">
        <StepHeader index={0} step={create} />
        <StepHeader index={1} step={save} />
        {creating && (
          <s-stack direction="block" gap="small-200">
            {aiEnabled ? (
              <s-paragraph>
                Use Create with AI below to build models from your product photos. Saving a model adds try-on to its product.
              </s-paragraph>
            ) : (
              <s-paragraph>
                {create.state === 'current'
                  ? 'Upload a 3D model of your frame to get started.'
                  : 'Add try-on to a product with your model.'}
              </s-paragraph>
            )}
            <s-stack direction="inline">
              <s-button variant={aiEnabled ? 'tertiary' : 'primary'} onClick={onUploadModel}>
                {!aiEnabled && create.state !== 'current' ? 'Add try-on' : 'Upload a .glb model'}
              </s-button>
            </s-stack>
          </s-stack>
        )}
        <StepHeader index={2} step={turnOn} />
        {turnOn.state === 'current' && (
          <s-stack direction="block" gap="small-200">
            <s-paragraph>
              One click adds the Try-on button to every product with a model. Your theme editor opens in a new tab
              with try-on already switched on: click Save there, then come back to this tab.
            </s-paragraph>
            <s-stack direction="inline" gap="small-200">
              <TopLevelAdminAction
                href={embedUrl}
                variant="primary"
                newTab
                accessibilityLabel="Turn on try-on (opens your theme editor in a new tab)"
              >
                Turn on try-on
              </TopLevelAdminAction>
              {storefrontUrl && (
                <a href={storefrontUrl} target="_blank" rel="noreferrer" style={SECONDARY_LINK}>
                  View on your store
                </a>
              )}
              <s-button variant="tertiary" onClick={onCheckAgain}>Check again</s-button>
            </s-stack>
            <s-text color="subdued">
              This step checks itself off as soon as you save. If it doesn&apos;t, click Check again.
            </s-text>
          </s-stack>
        )}
      </s-stack>
    </s-section>
  )
}
