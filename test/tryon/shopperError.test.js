import { describe, expect, it } from 'vitest'
import { CameraError, describeCameraError } from '../../src/support/capabilities.js'
import { FAILURE_REASONS } from '../../src/support/failureReport.js'
import { GlassesUnavailableError } from '../../src/support/glassesRequest.js'
import { TryOnError, toShopperError } from '../../src/support/tryOnError.js'

describe('what a shopper is told when the try-on fails', () => {
  it.each([
    ['the tracker library', new Error('INTERNAL: Service "kGpuService" was not provided\n=== Source Location Trace: ===')],
    ['a missing engine file', new TypeError('Failed to fetch dynamically imported module: https://app.example/assets/x.js')],
    ['a broken glasses file', new SyntaxError('Unexpected token')],
    ['an error with a reason of its own', Object.assign(new Error('raw text'), { reason: 'something-else' })],
    ['a rejection that is not an error', 'raw text'],
    ['nothing at all', undefined],
  ])('never shows the text of %s, but keeps it for the console', (_, raw) => {
    const shown = toShopperError(raw)
    expect(shown.message).toBe('The try-on couldn’t start. Please try again.')
    expect(shown.recoverable).toBe(true)
    expect(shown.cause).toBe(raw)
    expect(FAILURE_REASONS.has(shown.reason)).toBe(true)
  })

  it.each([
    ['camera', new CameraError(describeCameraError({ name: 'NotAllowedError' }))],
    ['glasses', new GlassesUnavailableError('No plan.', { recoverable: false })],
    ['tracker', new TryOnError('tracker-lost', 'Interrupted.')],
  ])('leaves a %s message that was written for shoppers as it is', (_, error) => {
    expect(toShopperError(error)).toBe(error)
  })
})
