// What each OpenAI call used, per shop, so the owner can see what every store
// costs in OpenAI credit (Pulse reads this table). Only token counts are kept:
// prices change, so the dollar amount is worked out by whoever reads the rows.
// Recording is best effort and never breaks the feature that made the call.

const int = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0)

/**
 * Turns an OpenAI `usage` object into this table's columns. Handles both the
 * Responses API shape (input_tokens_details.cached_tokens) and the Images API
 * shape (input_tokens_details.image_tokens).
 */
export function usageColumns(usage, { containers = 0 } = {}) {
  if (!usage || typeof usage !== 'object') return null
  const inputDetails = usage.input_tokens_details ?? {}
  const outputDetails = usage.output_tokens_details ?? {}
  return {
    inputTokens: int(usage.input_tokens),
    cachedInputTokens: int(inputDetails.cached_tokens),
    inputImageTokens: int(inputDetails.image_tokens),
    outputTokens: int(usage.output_tokens),
    outputImageTokens: int(outputDetails.image_tokens),
    containers: int(containers),
  }
}

/**
 * Saves one call's usage. `ref` identifies the call (the OpenAI response id,
 * or the photo try-on attempt), so recording it twice keeps one row.
 */
export async function recordOpenAiUsage(db, { shop, feature, model, ref, usage, containers = 0 }) {
  const columns = usageColumns(usage, { containers })
  if (!columns || !shop || !ref) return
  try {
    await db.openAiUsage.createMany({
      data: [{ shop, feature, model, ref: String(ref), ...columns }],
      skipDuplicates: true,
    })
  } catch (error) {
    console.warn('OpenAI usage not recorded', feature, ref, error?.message)
  }
}
