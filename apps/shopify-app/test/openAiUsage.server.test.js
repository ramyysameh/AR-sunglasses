import { describe, expect, it } from 'vitest'
import { recordOpenAiUsage, usageColumns } from '../app/openAiUsage.server.js'

function fakeDb({ fail = false } = {}) {
  const rows = []
  return {
    rows,
    openAiUsage: {
      createMany: async ({ data, skipDuplicates }) => {
        if (fail) throw new Error('db down')
        for (const row of data) {
          if (skipDuplicates && rows.some((r) => r.ref === row.ref)) continue
          rows.push(row)
        }
        return { count: data.length }
      },
    },
  }
}

describe('usageColumns', () => {
  it('reads the Responses API shape', () => {
    expect(usageColumns({
      input_tokens: 1200,
      input_tokens_details: { cached_tokens: 800 },
      output_tokens: 300,
      output_tokens_details: { reasoning_tokens: 100 },
    }, { containers: 2 })).toEqual({
      inputTokens: 1200,
      cachedInputTokens: 800,
      inputImageTokens: 0,
      outputTokens: 300,
      outputImageTokens: 0,
      containers: 2,
    })
  })

  it('reads the Images API shape', () => {
    expect(usageColumns({
      input_tokens: 2000,
      input_tokens_details: { text_tokens: 400, image_tokens: 1600 },
      output_tokens: 1056,
    })).toMatchObject({ inputTokens: 2000, inputImageTokens: 1600, outputTokens: 1056 })
  })

  it('returns null without usage and ignores junk numbers', () => {
    expect(usageColumns(null)).toBeNull()
    expect(usageColumns({ input_tokens: -5, output_tokens: 'x' })).toMatchObject({ inputTokens: 0, outputTokens: 0 })
  })
})

describe('recordOpenAiUsage', () => {
  const call = { shop: 'a.myshopify.com', feature: 'model', model: 'gpt-6.2-sol', ref: 'resp_1', usage: { input_tokens: 10, output_tokens: 5 } }

  it('keeps one row per call however often it is recorded', async () => {
    const db = fakeDb()
    await recordOpenAiUsage(db, call)
    await recordOpenAiUsage(db, call)
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0]).toMatchObject({ shop: 'a.myshopify.com', feature: 'model', ref: 'resp_1', inputTokens: 10, outputTokens: 5 })
  })

  it('skips calls without usage', async () => {
    const db = fakeDb()
    await recordOpenAiUsage(db, { ...call, usage: null })
    expect(db.rows).toHaveLength(0)
  })

  it('never throws when the database fails', async () => {
    await expect(recordOpenAiUsage(fakeDb({ fail: true }), call)).resolves.toBeUndefined()
  })
})
