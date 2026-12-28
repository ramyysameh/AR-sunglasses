// Wording of the Analytics page (app.analytics.jsx). No server or React imports.

// Below this many visitors in a group, a couple of sales would swing the rate.
export const MIN_GROUP = 100

export function rate(count, total) {
  if (total === 0) return '–'
  return `${Number(((count / total) * 100).toFixed(1))}%`
}

export const tooEarly = ({ used, notUsed }) => Math.min(used.visitors, notUsed.visitors) < MIN_GROUP

/** The comparison in one sentence. States what happened, never why. */
export function summaryLine(totals) {
  const { used, notUsed } = totals
  if (used.visitors + notUsed.visitors === 0) return 'No visitors counted in this period yet. Numbers appear once shoppers visit a product page with a try-on button.'
  if (tooEarly(totals)) {
    return `Too early to compare: each group needs at least ${MIN_GROUP} visitors.`
  }
  return `${rate(used.purchases, used.visitors)} of visitors who used try-on bought a try-on product afterwards, compared with ${rate(notUsed.purchases, notUsed.visitors)} of those who did not use it.`
}

/** For Shopify admin > Analytics. Names as declared in extensions/tryon-app-events. */
export const shopifyQuery = (handle, days) => [
  'FROM app_events',
  `  SHOW event."${handle}".tryon_opened.tryons_opened,`,
  `    event."${handle}".tryon_added_to_cart.tryon_carts,`,
  `    event."${handle}".tryon_purchased.tryon_purchases`,
  '  TIMESERIES day',
  `  SINCE -${days}d UNTIL today`,
].join('\n')
