import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import SetupSteps from '../app/components/SetupSteps.jsx'

global.React = React

const steps = (states) => ({
  done: states.every((s) => s === 'done'),
  steps: [
    { id: 'create', title: 'Create 3D models', state: states[0] },
    { id: 'save', title: 'Review and save', state: states[1] },
    { id: 'turn-on', title: 'Turn on try-on in your store', state: states[2] },
  ],
})
const render = (states, extra = {}) => renderToStaticMarkup(React.createElement(SetupSteps, {
  setup: steps(states),
  embedUrl: 'https://s.myshopify.com/admin/themes/current/editor?context=apps',
  storefrontUrl: 'https://s.myshopify.com/products/aviator',
  aiEnabled: true,
  onUploadModel: () => {},
  onCheckAgain: () => {},
  ...extra,
}, React.createElement('div', { id: 'create-panel' })))

describe('SetupSteps', () => {
  it('numbers the three steps and marks the current one', () => {
    const html = render(['current', 'upcoming', 'upcoming'])
    expect(html).toContain('Create 3D models')
    expect(html).toContain('Review and save')
    expect(html).toContain('Turn on try-on in your store')
    expect(html).toContain('aria-current="step"')
    // The Create with AI panel lives on the page, not in the steps.
    expect(html).not.toContain('id="create-panel"')
    expect(html).toContain('Use Create with AI below')
    expect(html).toContain('Upload a .glb model')
  })

  it('offers the one-click switch and a storefront link on the last step', () => {
    const html = render(['done', 'done', 'current'])
    expect(html).toContain('Turn on try-on')
    expect(html).toContain('click Save there, then come back to this tab')
    expect(html).toContain('opens your theme editor in a new tab')
    expect(html).toContain('checks itself off as soon as you save')
    expect(html).toContain('View on your store')
    expect(html).toContain('href="https://s.myshopify.com/products/aviator" target="_blank" rel="noreferrer"')
    expect(html).toContain('Check again')
  })

  it('renders nothing once setup is done', () => {
    expect(render(['done', 'done', 'done'])).toBe('')
  })

  it('offers uploading a .glb as the primary action when AI is off', () => {
    const html = render(['current', 'upcoming', 'upcoming'], { aiEnabled: false })
    expect(html).toContain('Upload a 3D model of your frame to get started.')
    expect(html).not.toContain('Use Create with AI')
    expect(html).toMatch(/<s-button variant="primary"[^>]*>Upload a \.glb model<\/s-button>/)
  })

  it('offers Add try-on once a model exists and AI is off', () => {
    const html = render(['done', 'current', 'upcoming'], { aiEnabled: false })
    expect(html).toContain('Add try-on to a product with your model.')
    expect(html).toMatch(/<s-button variant="primary"[^>]*>Add try-on<\/s-button>/)
    expect(html).not.toContain('Upload a .glb model')
  })
})

describe('SetupSteps (unpaid, four steps)', () => {
  const unpaidSteps = (states) => ({
    done: false,
    steps: [
      { id: 'pick', title: 'Pick a product', state: states[0] },
      { id: 'create', title: 'Create its 3D model (free)', state: states[1] },
      { id: 'try', title: 'Try it on', state: states[2] },
      { id: 'plan', title: 'Choose a plan to go live', state: states[3] },
    ],
  })
  const renderUnpaid = (states, extra = {}) => renderToStaticMarkup(React.createElement(SetupSteps, {
    setup: unpaidSteps(states),
    embedUrl: 'https://s.myshopify.com/admin/themes/current/editor?context=apps',
    storefrontUrl: 'https://s.myshopify.com/products/aviator',
    pricingUrl: 'https://admin.shopify.com/store/s/charges/ar-try-on/pricing_plans',
    aiEnabled: true,
    onUploadModel: () => {},
    onCheckAgain: () => {},
    ...extra,
  }))

  it('at the plan step shows the four-step heading, a Choose a plan control and a plain top-level link', () => {
    const html = renderUnpaid(['done', 'done', 'done', 'current'])
    expect(html).toContain('Get try-on live in 4 steps')
    expect(html).toContain('Pick a product')
    expect(html).toContain('Try it on')
    expect(html).toContain('Choose a plan to go live')
    expect(html).toMatch(/<s-button[^>]*>Choose a plan<\/s-button>/)
    expect(html).toContain('<a href="https://admin.shopify.com/store/s/charges/ar-try-on/pricing_plans" target="_top"')
    expect(html).toContain('Open plans</a>')
    expect(html).not.toContain('Turn on try-on')
  })

  it('at the create step says the first model is free', () => {
    const html = renderUnpaid(['done', 'current', 'upcoming', 'upcoming'])
    expect(html).toContain('Your first 3D model is free')
    expect(html).toContain('Use Create with AI below')
    expect(html).not.toContain('Open plans')
  })

  it('at the pick step also says the first model is free', () => {
    expect(renderUnpaid(['current', 'upcoming', 'upcoming', 'upcoming'])).toContain('Your first 3D model is free')
  })

  it('says the free model is used, with no free promise, when the claim is consumed', () => {
    const html = renderUnpaid(['done', 'current', 'upcoming', 'upcoming'], { freeModelUsed: true })
    expect(html).toContain('Your free 3D model is used. Choose a plan to create more models.')
    expect(html).not.toContain('Your first 3D model is free')
  })

  it('at the try step tells the merchant to add try-on, with no QR promise', () => {
    const html = renderUnpaid(['done', 'done', 'current', 'upcoming'])
    expect(html).toContain('Add try-on to your product with your model, then preview it on your own face.')
    expect(html).toMatch(/<s-button[^>]*>Add try-on<\/s-button>/)
    expect(html).not.toContain('QR')
  })

  it('omits the plan controls when there is no pricing URL', () => {
    const html = renderUnpaid(['done', 'done', 'done', 'current'], { pricingUrl: null })
    expect(html).not.toContain('Open plans')
    expect(html).not.toMatch(/>Choose a plan<\/s-button>/)
  })
})
