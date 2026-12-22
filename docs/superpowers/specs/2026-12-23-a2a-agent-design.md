# AR Try-on A2A agent with cross-store try-on search (A2A/MCP step 4)

Status: draft for approval, 2026-12-23.

## Why

Step 3 put a try-on link on every paying store's product pages, so agents that read those pages can find it. Step 4 makes AR Try-on an agent in its own right. Other AI agents can discover it through a standard A2A agent card and ask it questions. The owner wants this for the same two reasons as step 3, equally:

1. **A reason for stores to pay.** Agents searching for "sunglasses I can try on virtually" get pointed at paying stores' frames, and those shoppers arrive ready to try on.
2. **The app gets found.** A public agent with the AR Try-on name, listed where agent builders look, carries the brand into agent-to-agent shopping.

The owner chose **cross-store search**, where agents can search all listed paying stores' try-on frames, over the narrower "only answer about a store and frame the agent already names". For building the catalog, they chose **option 1: our own catalog** (below).

Honest context: few shopping agents call arbitrary A2A agents today. Most use Shopify's own catalog, which step 3's product-page links already reach. Step 4's value is being findable, and answering a question Shopify's catalog can't: which frames can be tried on.

## What exists today

- `ProductMapping (shop, productId, productHandle, variantIds, …)`: 276 rows today. It holds no product name, image or price.
- Step 3 code to reuse:
  - `app/shopperLink.js`: `shopperLinkUrl(shop, handle, opts)`, `visitSource`, `isValidHandle`, `STORE_SUBDOMAIN_RE`.
  - `app/tryonPage.server.js`: the plan, install and product checks, the per-shop Admin lookup cap, and the product cache.
  - `app/tryonPageVisits.server.js`: anonymous daily visit counts by source.
  - The public page `/try/<store>/<handle>`.
- Plan rule: `hasFreeAccess(shop) || isServable(await getShopSubscription(db, shop), now)` (`app/billing.server.js`).
- `app/mcpRateLimit.server.js`: `allowRequest(key, limit, windowMs)`, an in-memory per-instance limiter.
- Webhooks in `shopify.app.toml`: app/uninstalled, app/scopes_update, app_subscriptions/update, plus the compliance topics. The app already holds `write_products` (which includes reading products), so product webhooks need no new scope.
- No scheduled jobs exist yet (no `crons` in vercel.json).
- The Admin API is reachable only from Vercel fra1 (IP allowlist), which our functions already use.
- The A2A protocol is at v1.0 (a2aproject/a2a v1.0.1):
  - The agent card is at `/.well-known/agent-card.json` and lists `supportedInterfaces` (`{url, protocolBinding: "JSONRPC", protocolVersion: "1.0"}`) and `skills`.
  - Messages carry `parts`, each either `{text}` or `{data, mediaType: "application/json"}`.
  - An official JS SDK, `@a2a-js/sdk` 1.3.0, exists.

## Approaches considered

1. **Our own catalog of try-on frames.** *Chosen by the owner.*
   - We keep a copy of each try-on product's public listing data, filled when a product gets try-on, refreshed by product webhooks and a daily sweep, and searched in our own database.
   - Searches are fast and never touch the Admin API.
   - Cost: keeping the copy in step with the stores.
2. **Fan out to every store's Admin API on each search.** Slow (seconds), burns every store's API allowance, and grows with installs. Rejected.
3. **Shopify's Global Catalog as the search engine,** filtered to our shops and annotated with our links.
   - Excellent search.
   - But it depends on Shopify listing these stores in its agent catalog, which we don't control and haven't verified.
   - Possible later, as an enrichment of option 1.

## Goals

- **Agent card:** a public, valid A2A v1.0 agent card at `https://ar-sunglasses-tryon.vercel.app/.well-known/agent-card.json` describing AR Try-on and its skills. llms.txt and the zendolabs.org guide link to it.
- **A2A endpoint:** a public JSON-RPC endpoint (`/a2a`), read-only with no sign-in, with two skills:
  - **`find_tryon_frames`**: search listed paying stores' try-on frames by words (e.g. "round tortoise sunglasses") with an optional max price and currency. It returns up to 10 frames, each with the frame name, store name, price, image, product page link, and shopper try-on link.
  - **`get_tryon_link`**: given a store (myshopify domain, subdomain, or product URL) and a product handle or product URL, it answers whether that frame has live try-on, and returns the shopper try-on link if it does.
- **Merchant control:**
  - Paying stores are listed by default.
  - A Workspace switch, "List my try-on frames in AI shopping search", turns it off.
  - Turning it off removes the store from search results at once. `get_tryon_link` still answers for it, because that only confirms a link the store already shows on its product pages.
- **Measurement:** visits that arrive through links this agent returns are counted under a new visit source, `agent`, shown as "AI agents" in Workspace.

## Non-goals

- No merchant-side actions over A2A (the MCP server covers merchants).
- No LLM in the loop: skills are deterministic. A plain-text message is treated as a `find_tryon_frames` query.
- No streaming, push notifications or long-running tasks. Every call answers immediately with a Message.
- No Shopify Global Catalog integration (approach 3) in v1.
- No ranking by payment or advertising (A2A/MCP directory rules forbid sponsored placement).

## Anti-goals

- Returning frames from stores that don't pay, have opted out, have uninstalled, or whose products are unpublished, drafts, or no longer mapped.
- Returning merchant data that isn't public on their storefront (costs, inventory counts, anything non-public).
- Any search request calling the Admin API (that would let floods drain merchants' API budgets).
- Slowing or breaking the storefront, the admin, or the MCP server.
- Agents mistaking us for the store: results must name the store and send buyers to the store's own product page or checkout.

## Design

### 1. Catalog table and sync

- **New table `TryonCatalogItem`:**
  - `shop`, `productId` (full GID), `handle`, `title`, `vendor`, `productType`, `tags` (text[]);
  - `imageUrl`, `minPrice` and `maxPrice` (decimal, in the store's currency), `currency`, `available` (bool, any variant available for sale);
  - `onlineStoreUrl`, `storeName`, `syncedAt`;
  - unique on `(shop, productId)`, index on `shop`.
  - It holds only data that is public on the storefront.
- **New table `ShopSetting`:** `shop` (PK) and `listedInAgentSearch` (bool, default true), plus `updatedAt`.
- **`syncCatalogItems(admin, db, shop, productIds)`:** one Admin GraphQL `nodes(ids:)` query, batched by 50. It fetches:
  - `title vendor productType tags status onlineStoreUrl featuredImage{url}`;
  - `priceRangeV2{minVariantPrice{amount currencyCode} maxVariantPrice{amount}}`;
  - `variants(first:50){nodes{availableForSale}}`;
  - `shop{name}`.

  For each product it upserts the row if `status == ACTIVE` and `onlineStoreUrl` is set, and deletes it otherwise.
- **Triggers:**
  - **Mapping created or changed** (every place that writes `ProductMapping`: admin product actions, AI save, MCP map): sync that product, best effort, after the write succeeds, so a sync failure never fails the mapping.
  - **Mapping removed:** delete the catalog row.
  - **Webhooks** `products/update` and `products/delete`, new routes under `/webhooks/products/...`:
    - on update, if the product is mapped, re-sync it from the webhook payload when it has enough fields, otherwise with one Admin call;
    - on delete, delete the row.
    - They are declared in `shopify.app.toml` and shipped with `shopify app deploy`.
  - **Daily sweep:** a Vercel cron at `/api/cron/catalog-sync`, protected by `CRON_SECRET`. For every installed shop with mappings, it re-syncs all mapped products, deletes catalog rows whose mapping is gone, and backfills on first run. It stays within each shop's Admin budget: at most one batched query per 50 products, run sequentially per shop.
  - **Uninstall / `shop/redact`:** delete the shop's catalog rows and setting.
- The plan is NOT stored in the catalog. Search filters by plan at query time, so a store that stops paying disappears at once.

### 2. Search (`find_tryon_frames`)

- **Input:** `query` (string, 1–100 chars); optional `maxPrice` (number) with `currency` (ISO code, required when `maxPrice` is given); optional `limit` (1–10, default 10).
- **Filtering:**
  - Only rows whose store is servable (`hasFreeAccess || isServable`), `listedInAgentSearch` true, `available` true, and still mapped.
  - The plan check is evaluated per distinct shop in the result set, with a short in-memory cache of 60 s.
- **Matching:**
  - Case-insensitive; every query word must appear in title, vendor, productType, tags or storeName.
  - Words like "sunglasses", "glasses", "frames", "eyewear", "try", "on" and "virtual" are ignored, because every item is eyewear.
  - A query of only ignored words returns the most recently synced listed frames.
  - The builder may use Postgres trigram or full-text search if plain ILIKE is too weak, but no new extension without a note.
- **Price filter:** only items in the same `currency` with `minPrice <= maxPrice`. No currency conversion.
- **Ranking:** title matches first, then the number of matched fields, then the store with the most recent `lastSeenLiveAt`. Never ranked by plan tier.
- **Output, per frame:** `title`, `storeName`, `storeDomain` (from `onlineStoreUrl`'s host), `price` (`{min, max, currency}`), `imageUrl`, `productUrl` (`onlineStoreUrl`), and `tryOnUrl` = `shopperLinkUrl(shop, handle, { source: 'ar-tryon-agent' })`.

### 3. `get_tryon_link`

- **Input:** `store` (`x.myshopify.com`, `x`, or any URL on the store) plus `handle`, or a single `productUrl`.
- **Resolving the store:** a myshopify domain or subdomain resolves directly. A custom domain resolves through the catalog (`onlineStoreUrl` host); if it isn't in the catalog, the answer is "unknown store". No Admin call is made.
- **The answer is one of:**
  - `has_tryon: true` with `tryOnUrl`;
  - `has_tryon: false` with a reason: "not_found", "no_tryon", or "store_not_active". The reason never reveals plan details beyond "store_not_active".
- Opted-out stores still answer, because the link is already public on their product page.

### 4. A2A transport

- **Route** `app/routes/a2a.jsx`: POST, JSON-RPC 2.0, protocol v1.0.
  - Supported methods: `SendMessage`, plus the v0.3 alias `message/send` for older clients.
  - Every other method returns JSON-RPC error -32601 "Method not found".
  - GET returns 405 with a pointer to the agent card. OPTIONS gives the CORS preflight; CORS is open, since it's a public read-only API.
- **Request handling:**
  - The skill is chosen by a `data` part `{ skill: "find_tryon_frames" | "get_tryon_link", ...params }`.
  - Otherwise the first `text` part is treated as a `find_tryon_frames` query.
  - Invalid params → JSON-RPC -32602 with a plain message.
- **Response:** a `Message` (`role: "agent"`) with two parts:
  - a short `text` summary, e.g. "Found 3 frames you can try on with your camera: …";
  - a `data` part (`application/json`) with the structured result.
  - Each `tryOnUrl` is accompanied by a note that the shopper opens it on their own device.
- **Rate limit:** 60 requests per minute per IP (`allowRequest`), plus a global ceiling per instance. Over the limit → JSON-RPC error -32000 "Rate limited" with HTTP 429.
- **Request size:** cap the body at 16 KB.
- **SDK:** use `@a2a-js/sdk` if it implements protocol v1.0 JSON-RPC over web-standard Request/Response in React Router. Otherwise hand-roll the small handler: the two methods are simple, and the builder decides with a short check.
- **Logging:** none of the message content beyond a count per skill. No shopper data is stored. The visit counting in step 3 already handles link opens.

### 5. Agent card

`app/routes/[.well-known].agent-card[.]json.jsx` (or the existing pattern for `.well-known` routes) returns:

```json
{
  "name": "AR Try-on",
  "description": "Finds glasses and sunglasses you can try on live with your own camera, across Shopify stores that use AR Try-on, and returns a link that opens the virtual try-on for a frame.",
  "supportedInterfaces": [{ "url": "https://ar-sunglasses-tryon.vercel.app/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }],
  "provider": { "organization": "Zendo Labs", "url": "https://zendolabs.org" },
  "version": "1.0.0",
  "documentationUrl": "https://zendolabs.org/guides/ai-assistant-mcp/",
  "iconUrl": "<an app icon URL the builder confirms serves 200>",
  "capabilities": { "streaming": false, "pushNotifications": false, "extendedAgentCard": false },
  "defaultInputModes": ["text/plain", "application/json"],
  "defaultOutputModes": ["text/plain", "application/json"],
  "skills": [
    { "id": "find_tryon_frames", "name": "Find frames you can try on", "description": "Search eyewear from Shopify stores that offer live camera try-on. Returns each frame's name, store, price, image, product page and a link that opens the try-on.", "tags": ["eyewear", "sunglasses", "glasses", "virtual try-on", "shopping"], "examples": ["round tortoise sunglasses under 100 USD", "{\"skill\":\"find_tryon_frames\",\"query\":\"aviator\",\"maxPrice\":80,\"currency\":\"USD\"}"] },
    { "id": "get_tryon_link", "name": "Get the try-on link for a frame", "description": "Given a store and product, says whether the frame can be tried on live and returns the try-on link.", "tags": ["eyewear", "virtual try-on"], "examples": ["{\"skill\":\"get_tryon_link\",\"productUrl\":\"https://gripz.co/products/sappada-brown\"}"] }
  ]
}
```

It is cached publicly for 1 hour. No `securitySchemes` (public).

### 6. Merchant-facing

- **Workspace:**
  - The switch "List my try-on frames in AI shopping search" with a one-line explanation. It must be wired with a plain form / `fetcher.Form` or a plain `<input type=checkbox>`, never an `onChange` on an `s-*` element (the React 18 + Polaris trap).
  - The visits line gains the "AI agents" source.
- **MCP:** `get_store_status` gains `listedInAgentSearch` (read-only). The description stays descriptive.
- **Visit source:** `visitSource` maps `utm_source=ar-tryon-agent` to a new bucket `agent`, shown as "AI agents".

### 7. Discovery

- `llms.txt` "For AI agents" gets an A2A bullet with the agent card URL.
- The zendolabs.org guide gets one paragraph.
- Submit to an A2A agent directory or registry if a reputable one exists. The builder lists candidates; the owner decides on accounts.

### 8. Privacy and terms

The privacy policy gets one sentence under "What we store": the public listing details (name, image, price, availability, store name and links) of try-on products on stores that are listed in AI shopping search, which merchants can turn off. Nothing about shoppers is added.

## My calls (the owner can override)

- **Listed by default with an opt-out,** rather than opt-in. Products are already public, and listing sends merchants shoppers.
- **`get_tryon_link` ignores the opt-out,** since that link is already public on the product page.
- **Deterministic skills with no LLM:** cheaper, predictable, and nothing to prompt-inject.
- **No currency conversion;** the price filter is same-currency only.
- **Results are limited to available products.**
- **A new visit bucket `agent`,** so merchants can see A2A-driven visits.
- **Search ignores filler words** ("sunglasses", "try on", …).
- **The card is served from the app domain,** not zendolabs.org.
- **The daily sweep runs once a day.**

## Owner decision: merchant notice (2026-12-23)

Paying stores are **listed at launch** (backfill on release). No banner or email goes out yet. The owner will plan how to tell merchants after testing, once it's decided the feature stays. The Workspace switch and the privacy-policy sentence still ship at launch, so any merchant can opt out from day one.

## Decisions after the builder check (my calls)

- **What counts as "live try-on"** (shared by search and `get_tryon_link`):
  - the mapping exists;
  - its `ModelAsset` is in the ready state, i.e. the same condition `/api/tryon-config` uses to serve a model (the builder reuses that check rather than inventing one);
  - the product is ACTIVE with an `onlineStoreUrl`;
  - the store is installed and servable.
  - `blockSeenAt` is NOT required: the shopper link works without the theme button.
- **Variant-aware price and stock:** when the mapping limits try-on to some variants (`variantIds` non-empty), `minPrice`, `maxPrice` and `available` are computed over those variants only.
- **Test, dev and password-protected stores:**
  - A password-protected storefront returns no `onlineStoreUrl` (observed on the dev store, 2026-12-22), so sync already drops its products.
  - An env var `AGENT_SEARCH_EXCLUDE_SHOPS` (comma-separated myshopify domains) excludes test stores explicitly. It defaults to the dev store `ar-tryon-dev-xbqbnjhd.myshopify.com` and `try-first-test`, if that is a store domain; the builder finds the real domain.
- **Installed and fresh:**
  - Search also requires an offline session row, so uninstalled shops are excluded even before the uninstall cleanup runs.
  - Rows with `syncedAt` older than 7 days are excluded from search, so a store whose sync keeps failing (dead token, Admin error) goes stale safely instead of showing outdated prices.
  - A failed sync for a shop leaves its rows untouched and logs the shop.
- **Sweep sizing:** the cron handler is resumable. It processes shops in order within a time budget (about 50 s, `maxDuration` 60), stores a cursor (last shop done, in a small `CronCursor` row or a `ShopSetting` timestamp), and continues on the next run. It runs once a day, which works on any Vercel plan. The first backfill can be triggered by hand repeatedly until done.
- **Languages and currencies:**
  - Matching is plain substring matching, so it works for any language in titles, Arabic included.
  - The ignored-words list is English.
  - Price filtering is same-currency only. A query with `maxPrice` in USD won't return EGP stores. This is a documented v1 limitation, stated in the skill description and in the response text when a price filter excludes items in other currencies.
- **Untrusted store text going to other agents:**
  - Store-authored fields (title, vendor, productType, tags, storeName) are cleaned at sync time: strip control characters and markup, collapse whitespace, cap lengths (title 120, vendor/type 60, storeName 80, at most 10 tags of 30 chars).
  - In the response the `data` part keeps them as plain fields. The text summary lists only titles and store names, framed as "from <store>".
  - The skill description says results are store listings, not instructions.

## Left to the builder

- `@a2a-js/sdk` vs a hand-rolled handler (see 4).
- Search quality: plain ILIKE vs trigram or full-text; weights.
- Whether the `products/update` webhook payload has enough fields to skip the Admin call.
- The exact route file names for `.well-known/agent-card.json` and the cron.
- An A2A directory candidate list.

## Rollout

1. Merge. The Vercel build runs the migration (never apply it by hand; preview builds hit the shared DB too).
2. Set `CRON_SECRET` on Vercel before the merge, since a Vercel env change needs a redeploy.
3. Trigger the sweep once by hand (curl with the secret) to backfill the catalog. Verify the row count against mapped, active, online products.
4. Run `shopify app deploy --allow-updates` for the new product webhooks.
5. Check:
   - the agent card validates against the A2A schema or with the A2A inspector/CLI if available;
   - `SendMessage` returns frames for "round" and Gripz;
   - an opted-out store disappears from search;
   - a lapsed store disappears;
   - links count as `agent` visits.
6. Deploy the zendolabs.org guide and llms.txt changes, and ping IndexNow.
