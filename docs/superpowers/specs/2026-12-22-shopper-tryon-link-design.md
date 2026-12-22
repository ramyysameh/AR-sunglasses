# Shopper try-on link and product-page markup (A2A/MCP step 3)

Status: draft for approval, 2026-12-22. Owner decisions recorded the same day.

## Why

Shoppers increasingly ask an AI agent (ChatGPT, Claude, Gemini, Perplexity) to help them pick sunglasses. Today such an agent can't tell that a frame at an AR Try-on store can be tried on, and it has nothing to hand the shopper. The owner wants this for two reasons, equally:

1. **A reason for stores to pay.** Shoppers who arrive from an agent can try the frame on at once, which makes AR Try-on worth more to a paying store.
2. **The app gets found.** Every link an agent passes on is a branded AR Try-on moment, so the app gets seen and recommended.

## What exists today

- A product has try-on when the app-owned metafield `$app:tryon.enabled` is set. The admin and the MCP tools write it whenever a product is mapped. `$app:tryon.variants` limits try-on to some variants.
- Shoppers can only reach try-on through the theme: the app embed (or app block) renders `snippets/tryon_core.liquid`. That is a Try-on `<button>` that opens a `<dialog>`, and inside it an iframe of `https://ar-sunglasses-tryon.vercel.app/tryon/index.html?shop=…&productId=<GID>&gscale=…` with `allow="camera; fullscreen"`.
- Unpaid stores lose their buttons at runtime: the snippet's script calls `/api/tryon-available?shop=…` and withdraws the root. The Liquid itself renders for every store.
- There is no shareable shopper link (only 24-hour signed merchant preview links). There is also no structured data saying a product has try-on.
- Shopify's own agent catalog (Shop MCP / UCP Catalog) returns standard product fields, a product URL and media (`image`, `video`, `external_video`, `model_3d`). It does not return app metafields. So agents only learn about try-on from the product page, or from a link someone gives them.
- Privacy policy promise: "We store no data about shoppers. We do not track visitors, log try-on sessions, or build profiles."

## Approaches considered

1. **Store-domain try-on link plus product-page markup.** *Chosen by the owner.* A real URL on the store's own domain opens the camera try-on for one product. The product page carries structured data and a real link pointing at it. Reaches every agent that reads product pages, keeps the store's trusted domain, and carries the AR Try-on name. Weakness: schema.org has no "try-on" type, so the markup is a convention that agents have to read as such.
2. **Upload the 3D model as Shopify product media (`model_3d`).** Biggest reach, because it goes through Shopify's catalog to every checkout-capable agent. But it is a spin viewer, not face try-on. It also shows in the merchant's product gallery and carries no AR Try-on name, so it fails the second reason. Possible later as a store opt-in.
3. **Our own shopper-facing agent endpoint** (MCP/A2A) answering "which frames here can I try on?". Fully branded, but agents must discover us first. This is step 4, and it will reuse this step's links.

## Goals

- Every try-on product on a store with an active plan has a public link on the store's domain: `https://<store domain>/apps/try-on/<product handle>`. It opens live camera try-on for that frame, with a clear way back to the product and to add it to the cart.
- The product page tells agents and crawlers that link exists: in JSON-LD, and as a real `href` on the Try-on button.
- The try-on page itself reads well to an agent that fetches it: a title, a one-line description, the store's name, the product link and "Virtual try-on by AR Try-on".
- Merchants don't have to do anything. Stores that already have the app embed or block on get it with the next app deploy.
- Merchants can find and share the link: in the admin's product list or Workspace card, and in the MCP `list_tryon_products` output.

## Non-goals

- No Shopify product media changes (approach 2).
- No shopper-facing MCP/A2A endpoint (step 4).
- No change to how try-on itself works: same engine, same fit and the same paid-plan rule.
- No llms.txt on merchant stores (apps can't serve it).

## Anti-goals (would make this a failure even if it works)

- Breaking or slowing the existing Try-on button or theme layout on any store.
- A shopper link that opens the camera on a store with no plan, or that shows the wrong frame (the "default model" fallback).
- Markup that search engines read as cloaking or as a duplicate product page, hurting the merchant's SEO.
- Collecting data about shoppers beyond what the privacy policy allows. The visit counts are anonymous daily totals, and the policy says so (Design §3).

## Constraints

- **App proxy** (Shopify): configured in `shopify.app.toml` as `[app_proxy] prefix = "apps", subpath = "try-on", url = "/proxy/try-on"`. It reaches stores only through `shopify app deploy`.
  - Merchants can rename the prefix or subpath per store, so the page must build its own links from the `path_prefix` query parameter, never hard-coded.
  - Shopify strips cookies.
  - Every request must be verified with `authenticate.public.appProxy(request)`: 401 when verification fails, 500 when the client secret is missing.
- **Liquid response:** returning `Content-Type: application/liquid` makes Shopify render the page inside the store's theme (header, footer, fonts). That gives the store's look for free and lets the page use Liquid's `product` lookups.
- **Product lookup by handle** happens on our server, through the app's offline session (`unauthenticated.admin(shop)`), which runs only from Vercel fra1 because of the Admin API IP allowlist. The proxy runs on our Vercel functions, so this holds.
- **Unpaid stores:** the page must check `hasFreeAccess(shop) || isServable(subscription)`, the same rule as `/api/tryon-available`. JSON-LD in the theme is static Liquid, so it can't know the plan at render time (see "My calls").
- Engine iframe URL: the full product GID is required (a numeric id silently loads the default model). Trailing-slash rules on the engine URL are as documented in memory.

## Design

### 1. The try-on page: `GET /apps/try-on/<handle>` on the store's domain

Proxied by Shopify to `GET /proxy/try-on/<handle>` on our app, a new route `app/routes/proxy.try-on.$handle.jsx`.

1. Verify the proxy signature, which gives `shop`.
2. Check the plan, with the same rule as `/api/tryon-available`. No plan, or a lookup failure, means no camera: a 302 to the product page (`<path to /products/<handle>>`). The shopper still lands somewhere useful.
3. Look up the product by handle through the Admin API: `productByHandle` / `product(handle:)`, giving id, title, onlineStoreUrl, featured image and the `$app:tryon` metafields. Unknown handle, unpublished product, or no try-on means a 302 to the product page if it exists, otherwise to the store's home.
4. Return `application/liquid` that renders inside the theme:
   - A heading: "Try on {{ product title }}".
   - The engine iframe, filling the content area (`allow="camera; fullscreen"`), with the same URL the button uses (full GID). The theme's "Glasses size" slider (`gscale`, how big frames look on faces) lives in theme settings the server can't read, so the product page passes it in the link as `?size=<gscale>` when it isn't 1. The page clamps it to 0.5–2.5 and hands it to the engine; without it the page uses 1. The per-model "Size on face" still multiplies on top, because the engine reads it from tryon-config. The block's legacy `model_url` override is never carried in a link: a public link that loads any GLB URL onto the store's domain would be abusable, so the page always shows the product's mapped model.
   - A "Back to {{ product title }}" link to the product page, and an Add to cart form for the first available variant (a variant picker if there's more than one, limited to try-on variants when `$app:tryon.variants` is set).
   - A small "Virtual try-on by AR Try-on" credit, linking to the Shopify App Store listing with `utm_source=shopper-tryon&utm_medium=credit`. This is the brand moment. *Owner decision: App Store listing.* The builder confirms the listing handle.
   - Count the visit (section 3) before rendering.
   - `<link rel="canonical" href="<product URL>">` and a meta description, so search engines fold the page into the product rather than index a duplicate. Liquid in a proxy page can set these via the theme's `content_for_header`/`page_title` only partly; the builder confirms what renders in `<head>` on Dawn and Horizon and falls back to in-body tags if needed.
   - JSON-LD on this page too, the same node as on the product page (below).
5. Cache: `Cache-Control: private, max-age=0`. Plan and mapping changes must show at once, and Shopify caches proxied Liquid responses per store anyway.

### 2. Product-page markup (theme app extension, `tryon_core.liquid`)

When `tryon_enabled` is true, `tryon_core` additionally outputs:

- **JSON-LD** that attaches to the theme's own Product node through the same `@id` (Shopify's `structured_data` filter uses `<product URL>#product`; when the theme uses none, it still works as a standalone node):
  ```json
  {
    "@context": "https://schema.org",
    "@id": "https://<shop domain>/products/<handle>#product",
    "potentialAction": {
      "@type": "ViewAction",
      "name": "Virtual try-on with your camera",
      "description": "See this frame on your own face, live, in the browser. No app needed.",
      "target": "https://<shop domain>/apps/try-on/<handle>",
      "provider": { "@type": "Organization", "name": "AR Try-on by Zendo Labs", "url": "https://zendolabs.org/ar-try-on/" }
    }
  }
  ```
  The `target` is built from `shop.url` plus `routes.root_url`, plus `?size=` as above. The proxy path can't be read in theme Liquid, so it uses the default `/apps/try-on`. A store that renamed its proxy path gets a link that 404s. That is rare; see "Left to the builder".
- **A real link on the button.** The Try-on control becomes `<a href="…/apps/try-on/<handle>" role="button">`, keeping the existing `commandfor`/`command="show-modal"` dialog behaviour, with JS calling `preventDefault` so in-page clicks still open the dialog. Agents and crawlers see a normal link with the text "Try on". Without JS, or with middle-click or open-in-new-tab, shoppers get the full page. This must keep today's look and keyboard behaviour exactly (anti-goal 1).
- The JSON-LD is output only by the **app embed** placement, which is the store's on/off switch for try-on. An app block still renders hidden markup when the embed is off, so if the block emitted JSON-LD, a store that switched try-on off would keep advertising it. The embed renders on every product page when it's on, so one copy per page is guaranteed without relying on the JS dedupe. The `href` sits on the button in both placements; it is invisible to shoppers when the embed is off, but agents could still read it, so the builder should leave the href off a block root while the embed is off if that can be detected in Liquid, and otherwise accept it.
- Never output in the theme editor.

### 3. Visit counting (owner decision: yes, anonymous and aggregate only)

- **New table** `TryonPageVisit`: `shop`, `day` (UTC date), `source`, `count`, unique on `(shop, day, source)`. Each counted page view is one upsert that increments `count`.
- **`source`** is a short bucket, never a full URL:
  - `chatgpt`, `perplexity`, `gemini`, `claude`, `copilot`, `google`, `bing`, `store` (from the store's own product page), `direct` (no signal), `other`.
  - It comes from the `utm_source` query parameter first (ChatGPT and others add `utm_source=chatgpt.com` to links they hand out), then from the `Referer` header if Shopify forwards it. The builder checks which signals actually arrive through the proxy on the dev store.
  - The product page's own button link adds `utm_source=store`, so the merchant's own traffic doesn't look like agent traffic.
- **Nothing else is stored:** no IP, user agent, cookie, product or time of day. Bots are not filtered in v1; the counts are a signal, not billing.
- **Counting must never slow or break the page.** Await the upsert with a short timeout (about 300 ms), swallow any error, and count only responses that render the try-on, not redirects.
- **Showing it:**
  - Workspace gets one line, e.g. "Try-on page visits, last 30 days: 128 (ChatGPT 41, your product pages 70, …)".
  - The MCP tool `get_store_status` gains a `shopperVisits30d` object.
  - Agent visits are the "reason to pay" evidence for the merchant.
- **Privacy policy:**
  - New sentence under "What we store": "Daily counts of how many times each store's try-on page was opened, grouped by where the visit came from (for example an AI assistant or the store's own product page). These counts contain no information about any individual shopper."
  - The existing "We store no data about shoppers. We do not track visitors…" becomes "…beyond these anonymous daily counts".
- **Database change:** one new table in a new migration, applied to the shared Neon database the way earlier migrations were: the owner applies it, or it's applied through the Neon tool after review. This machine's safety hook blocks running the migration command directly.
- **Data removal:** visit rows are deleted with the rest of a shop's data on `shop/redact`.

### 4. Merchant-facing

- Admin Workspace and product rows: a "Shopper link" with a copy button for each try-on product, plus the visit line from section 3.
- MCP: `list_tryon_products` gains `shopperLink` per product, and `get_store_status` gains a one-line note that shopper links exist. The tool descriptions stay purely descriptive (directory rule).
- zendolabs.org guide and llms.txt: one paragraph on shopper links.

## My calls (the owner can override)

- **Path:** `/apps/try-on/<handle>`, readable and stable for agents.
- **JSON-LD shape:** `potentialAction` → `ViewAction` attached to the Product `@id`, chosen over a custom property, because it is valid schema.org and stays with the product.
- **Unpaid stores keep the static JSON-LD**, but the page redirects them to the product with no camera. Fixing this would need a shop-level app-data metafield kept in sync with billing. Not worth it in v1, since the button already disappears at runtime.
- **Canonical to the product page**, not indexed separately.
- **Credit line on the page** ("Virtual try-on by AR Try-on" with a link). It is small and below the try-on.
- **Embed off:** no new scope (`read_themes` would make every merchant re-approve). The markup disappears with the embed. A link someone already saved keeps working while the store pays and the product stays mapped. That is low harm, and the merchant ends it by unmapping the product. No separate "shopper links" switch in v1.
- **Glasses size travels in the link** (`?size=`, clamped), because the server can't read theme settings. Links from the admin and MCP have no size, so they use 1 × the per-model size; the admin copy nudges merchants toward the per-model "Size on face" setting, which applies everywhere.
- **Verify the proxy before building on it** (see Rollout step 0), so we never build a page for a path existing stores can't reach.

## Owner decisions (2026-12-22)

1. **Count visits:** yes, as anonymous daily totals per store and source, with the privacy policy updated (Design §3).
2. **Credit link:** goes to the Shopify App Store listing, not zendolabs.org.

## Left to the builder

- Exact `<head>` handling of a Liquid proxy page on Dawn and Horizon (canonical, meta description, title).
- Stores that renamed the proxy path: the page itself always works; only the product page's `target` assumes the default. The builder can read the real path from the first proxied request and store it per shop for the admin and MCP links.
- Variant picker details on the try-on page.
- Which of `utm_source` and `Referer` actually reach the app through the proxy, and the final source buckets.
- Tests:
  - proxy signature, plan, handle and redirect matrix;
  - a Liquid snapshot of the JSON-LD;
  - visit counting: one upsert per rendered page, none on redirects, never failing the page;
  - the button-as-link keeping dialog behaviour (an existing storefront test harness if there is one, else a Playwright check on the dev store).

## Rollout

0. **Proxy spike first, before any page code.** Add `[app_proxy]` to `shopify.app.toml` with a trivial route that returns `application/liquid` "ok". Run `shopify app deploy` and open `/apps/try-on/x` on the dev store, which installed months ago. If an existing install doesn't get the proxy, stop and bring it back to the owner. The fallback, a page on our own domain, changes the design.
1. Build behind nothing. It only affects products that already have try-on, on stores with the embed or block on. Apply the visit-count table to the database, and update the privacy policy in the same release as the counting.
2. `shopify app deploy` (app proxy + theme extension) → check on the dev store (`ar-tryon-dev-xbqbnjhd`):
   - the page loads in the theme;
   - the camera works on a phone;
   - redirects for an unknown handle and for a store without a plan;
   - the Rich Results test reads the JSON-LD.
3. Update the guide and llms.txt, then announce to merchants.
