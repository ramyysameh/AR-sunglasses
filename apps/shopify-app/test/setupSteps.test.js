import { describe, expect, it } from 'vitest'
import { setupSteps } from '../app/setupSteps.server.js'

const states = (input) => setupSteps(input).steps.map((s) => s.state)

describe('setupSteps', () => {
  const asset = { id: 'a', status: 'ready' }
  it('starts at creating models', () => {
    expect(states({ assets: [], mappings: [], storeLive: false })).toEqual(['current', 'upcoming', 'upcoming'])
  })
  it('moves to saving once a model exists, then to turning on', () => {
    expect(states({ assets: [asset], mappings: [], storeLive: false })).toEqual(['done', 'current', 'upcoming'])
    expect(states({ assets: [asset], mappings: [{ id: 'm' }], storeLive: false })).toEqual(['done', 'done', 'current'])
  })
  it('is done when the store has try-on on', () => {
    const setup = setupSteps({ assets: [asset], mappings: [{ id: 'm' }], storeLive: true })
    expect(setup.done).toBe(true)
    expect(setup.steps.every((s) => s.state === 'done')).toBe(true)
  })
  it('counts only ready (or reviewed) models for step one when nothing is mapped', () => {
    expect(states({ assets: [{ id: 'x', status: 'needs_manual' }], mappings: [], storeLive: false })[0]).toBe('current')
    expect(states({ assets: [{ id: 'x', status: 'needs_manual', fitReviewedAt: new Date() }], mappings: [], storeLive: false })[0]).toBe('done')
  })
  it('treats an existing mapping as step one done even with no ready asset', () => {
    expect(states({ assets: [], mappings: [{ id: 'm' }], storeLive: false })).toEqual(['done', 'done', 'current'])
    expect(states({ assets: [{ id: 'x', status: 'needs_manual' }], mappings: [{ id: 'm' }], storeLive: true })).toEqual(['done', 'done', 'done'])
  })

  describe('unpaid (try-before-plan) shops', () => {
    const unpaid = (input) => states({ ...input, paid: false })
    it('unpaid shop starts at pick with four steps', () => {
      const setup = setupSteps({ assets: [], mappings: [], storeLive: false, paid: false })
      expect(setup.steps.map((s) => [s.id, s.title])).toEqual([
        ['pick', 'Pick a product'],
        ['create', 'Create its 3D model (free)'],
        ['try', 'Try it on'],
        ['plan', 'Choose a plan to go live'],
      ])
      expect(setup.steps.map((s) => s.state)).toEqual(['current', 'upcoming', 'upcoming', 'upcoming'])
      expect(setup.done).toBe(false)
    })
    it('tracks a ready model that is not mapped yet', () => {
      expect(unpaid({ assets: [asset], mappings: [], storeLive: false })).toEqual(['done', 'done', 'current', 'upcoming'])
      expect(unpaid({ assets: [{ id: 'x', status: 'queued' }], mappings: [], storeLive: false })).toEqual(['done', 'current', 'upcoming', 'upcoming'])
    })
    it('unpaid shop with a mapped model is on "Choose a plan to go live"', () => {
      expect(unpaid({ assets: [asset], mappings: [{ id: 'm' }], storeLive: false })).toEqual(['done', 'done', 'done', 'current'])
    })
    it('never completes the plan step while unpaid, even with the embed live', () => {
      const setup = setupSteps({ assets: [asset], mappings: [{ id: 'm' }], storeLive: true, paid: false })
      expect(setup.done).toBe(false)
      expect(setup.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'current'])
    })
    it('paid shop keeps the three steps', () => {
      const setup = setupSteps({ assets: [asset], mappings: [], storeLive: false, paid: true })
      expect(setup.steps.map((s) => s.id)).toEqual(['create', 'save', 'turn-on'])
    })
    it('subscribing mid-flow keeps progress', () => {
      const input = { assets: [asset], mappings: [{ id: 'm' }], storeLive: false }
      expect(unpaid(input)).toEqual(['done', 'done', 'done', 'current'])
      expect(states({ ...input, paid: true })).toEqual(['done', 'done', 'current'])
    })
  })
})
