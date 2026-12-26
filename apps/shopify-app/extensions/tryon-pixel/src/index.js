import { register } from '@shopify/web-pixels-extension'
import { EVENT_NAMES, reportFor } from './reports.js'

// Keep in step with application_url and [network_access] in shopify.app.toml.
const ENDPOINT = 'https://ar-sunglasses-tryon.vercel.app/api/tryon-events'

register(({ analytics, settings }) => {
  for (const name of EVENT_NAMES) {
    analytics.subscribe(name, (event) => {
      const report = reportFor(event, settings)
      if (!report) return
      // A string body is sent as text/plain, so the browser asks no permission
      // first; keepalive lets it finish when the shopper leaves the page.
      fetch(ENDPOINT, { method: 'POST', body: JSON.stringify(report), keepalive: true }).catch(() => {})
    })
  }
})
