import { expect, it } from 'vitest'
import { lensStops } from '../src/core/generatedLens.js'
import { toEngineModelConfig } from '../src/tryon/fitMetadataAdapter.js'

it('limits the new renderer to identified OpenAI assets', () => {
  expect(toEngineModelConfig({}, '/manual').generatedAppearance).toBeUndefined()
  const appearance = { source:'openai' }
  expect(toEngineModelConfig({appearance}, '/generated').generatedAppearance).toBe(appearance)
})
it('keeps photo color over a studio backdrop and lets lighter bands show more detail', () => {
  const colors = [[80,50,41],[100,80,60],[200,160,140]]
  const stops = lensStops(colors)
  expect(stops[0].w).toBeGreaterThan(stops[2].w)
  stops.forEach((v,i) => colors[i].forEach((channel,c) => {
    expect(255*v.getComponent(c)*v.w + 238*(1-v.w)).toBeCloseTo(channel)
  }))
  expect(lensStops([[0,1,2]])).toBeNull()
})
