# Bulk model creation and try-on analytics

Date: 2026-12-26. Asked for by a merchant: create models for the whole catalogue
in batches of 100+, see what try-on does for sales, and get the interactions
into Google Analytics 4 and Shopify Analytics.

## What already existed

- "Create with AI" takes up to 10 products per request. Rows over the 10
  running at once wait in a queue that survives closing the page.
- Caps per shop: 200 starts a day, 600 a week (Sunday reset). **Unchanged here.**
- No cart, purchase or conversion data, and nothing sent to any analytics tool.

## 1. Create in bulk (`/app/bulk`)

- The merchant reads the whole catalogue or one collection. Products that have
  no try-on and at least 3 photos start ticked; the rest say why not.
- Starting writes one `BulkItem` row per product and returns at once. Up to 500
  products per request; plans with a model allowance stop at what is left of it.
- `pumpBulk` turns waiting rows into ordinary generations while slots are free:
  choose photos, copy them, create the generation. It is driven by the OpenAI
  webhook (each finished model starts the next), by the open page, and by a
  daily cron. The cron is what resumes a shop that stopped at the daily cap.
- Photos: the product's first photos, up to the first photo that belongs to
  another variant, so two colours are not mixed into one model. With fewer than
  3 of those, the first 4 photos.
- One product failing never stops the rest. "Couldn't reach the AI service" puts
  the product back and pauses, so an outage does not burn the daily cap.
- Review: a paged list with the 3D preview. Save, try again or discard one, or
  save everything that is ready. Nothing goes live without the merchant.

Not built: raising the caps, and saving without review.

## 2. Try-on analytics (`/app/analytics`)

Off until the merchant turns it on, which asks for two **optional** scopes
(`write_pixels`, `read_customer_events`). Other merchants are asked nothing.

- The storefront script publishes `ar_tryon:shown` and `ar_tryon:opened`. Our
  web pixel forwards those plus `product_added_to_cart` and `checkout_completed`
  to `/api/tryon-events`. Shopify only runs the pixel for visitors whose consent
  allows analytics.
- One `TryonVisitorDay` row per visitor and day, holding times only. The visitor
  is a keyed one-way hash. No IP, name, email, order or amount. 90 days.
- **Both groups are visitors who saw a product page with try-on available.**
  "Used try-on" = opened it. Their cart and purchase count only from the first
  opening on; for the others, from the first product page on. Only products
  that have try-on count, for both groups.
- The page says that people who try on may already have been likelier to buy, so
  the difference is not proof that try-on caused it, and that visitors without
  consent are missing. Under 100 visitors in a group it says it is too early.

The endpoint is public, so events can be forged. A per-shop key, the product
check against the shop's own mappings, and one row per visitor and day limit
what a forger can do; they can still inflate a store's own numbers.

## 3. Google Analytics 4 and Shopify Analytics

- **GA4:** the storefront script sends `ar_tryon_open` (product id and name)
  through the page's own `gtag`, or `dataLayer` for Tag Manager, once Shopify's
  Customer Privacy API allows analytics. Off by default. It reaches the same GA4
  user as the store's `add_to_cart` and `purchase`, so GA4 can compare the two
  groups itself. A store whose Google tag runs only inside Shopify's pixel
  sandbox has neither on the page; the page says how to check.
  Rejected: Measurement Protocol. It needs each merchant's API secret and
  loses the session unless we also read Google's cookies.
- **Shopify Analytics:** custom App Events (`analytics_app_events` extension)
  `tryon_opened`, `tryon_added_to_cart`, `tryon_purchased`, at most one per
  visitor and day. Merchants chart them with ShopifyQL (`FROM app_events`).
  Released event names cannot be changed freely.

## Rollout

Needs, in this order: the migration (additive), the app deploy, then
`shopify app deploy` for the scopes, the pixel, the events and the storefront
script. The app works without the extension release: bulk does not need it.
