# Shopper Try-on Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every try-on product on a paying store gets a public try-on page at `https://<store>/apps/try-on/<handle>`. Product pages point agents at it (JSON-LD plus a real link). Visits are counted anonymously, and merchants can copy the link.

**Architecture:**
- A Shopify app proxy forwards `/apps/try-on/*` to a new React Router route. The route verifies the signature, checks plan, product and mapping, counts the visit, and returns `application/liquid` that Shopify renders inside the store's theme.
- The theme app extension (`tryon_core.liquid`) adds the JSON-LD (embed placement only) and turns the Try-on control into a link that still opens the dialog.
- Shared pure helpers build links and classify sources. One new Prisma table holds daily counts.

**Tech Stack:**
- React Router 7 on Vercel (fra1), `@shopify/shopify-app-react-router`, Prisma on Neon.
- Theme app extension (Liquid), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-shopper-tryon-link-design.md` (approved 2026-12-22). Read it first.

All paths below are relative to `apps/shopify-app/` unless they start with `docs/` or `zendo-site/`.

## Global Constraints

- **Proxy config:**
  - `[app_proxy] prefix = "apps"`, `subpath = "try-on"`, `url = "/proxy/try-on"`.
  - Links the page builds for itself use the `path_prefix` query parameter, never a hard-coded `/apps/try-on`.
  - Every proxy request goes through `authenticate.public.appProxy(request)`. No session or failed verification gives 401.
- **Plan rule:** `hasFreeAccess(shop) || isServable(await getShopSubscription(db, shop), now)` (from `app/billing.server.js`). A lookup failure means no camera.
- **Engine URL:** `https://ar-sunglasses-tryon.vercel.app/tryon/index.html?shop=<shop>&productId=<full Product GID>&gscale=<size>`, with `allow="camera; fullscreen"`. Never a numeric id. Never a `model=` taken from a link.
- **Size:** query param `size`, clamped to 0.5–2.5. Missing or invalid means 1.
- **Exact copy:**
  - Credit text: `Virtual try-on by AR Try-on`.
  - JSON-LD: `"@type": "ViewAction"`, `"name": "Virtual try-on with your camera"`, `"description": "See this frame on your own face, live, in the browser. No app needed."`, `"provider": { "@type": "Organization", "name": "AR Try-on by Zendo Labs", "url": "https://zendolabs.org/ar-try-on/" }`.
  - Page heading: `Try on {{ product.title }}`.
- **Credit link:** the Shopify App Store listing plus `?utm_source=shopper-tryon&utm_medium=credit`. The product page's own button link adds `utm_source=store`.
- **Visit counting:**
  - `source` buckets: `chatgpt`, `perplexity`, `gemini`, `claude`, `copilot`, `google`, `bing`, `store`, `direct`, `other`.
  - Store only `shop`, `day` (UTC date), `source` and `count`.
  - Upsert timeout 300 ms; errors are swallowed; only rendered pages count.
- **Liquid safety:** anything the server writes into the Liquid body must be HTML-escaped and must have `{{`, `}}`, `{%`, `%}` neutralised. The handle used in Liquid lookups is the one the Admin API returned, validated against `^[a-z0-9][a-z0-9-]*$`, never the raw URL segment.
- **Database:** the migration is applied to the shared Neon DB by the owner or through the Neon tool after review. Don't run the migrate command from the shell; a local hook blocks it.
- **Deploy:** `shopify app deploy --allow-updates` reaches stores with the proxy and extension. Vercel deploys on merge to `main`.

## Review Focus

1. **A crafted URL tries to inject Liquid or HTML** (e.g. `/apps/try-on/%7B%7Bshop.email%7D%7D`). It must give a redirect or plain escaped text, never rendered Liquid. *Test in Task 3.*
2. **An old saved link whose product was renamed, unpublished or unmapped** must redirect to the product (or home) without ever opening the camera with the default model. *Test in Task 3.*
3. **A garbage `size` value** (`abc`, `99`, `-1`, `1e9`, empty) must give 1 or the clamped value, never NaN in the engine URL. *Test in Task 1.*
4. **The database is down while counting** must still render the page, and a slow upsert must not hold it beyond about 300 ms. *Test in Task 2.*
5. **A store on a locale URL (`/fr/products/...`) or with a renamed proxy path** must still get a working page, and the page's own links must use `path_prefix`. *Test in Task 3 (path_prefix) and Task 5 (`routes.root_url`).*

---

### Task 0: Proxy spike (gate for everything else)

**Files:**
- Modify: `shopify.app.toml` (add `[app_proxy]` per Global Constraints)
- Create: `app/routes/proxy.try-on.$.jsx` (temporary: verifies the signature, then returns `application/liquid` body `<p>AR Try-on proxy ok {{ shop.name }}</p>`, or a 302 to `/products/does-not-exist` when `?redirect=1`)

- [ ] **Step 1:** Add the config and the route. `npm run lint` and `npm run build` must be clean.
- [ ] **Step 2:** Get the owner's go-ahead, merge to `main`, wait for the Vercel deploy, then run `shopify app deploy --allow-updates`.
- [ ] **Step 3:** On `ar-tryon-dev-xbqbnjhd`, open `/apps/try-on/x`. Expected: the store's theme with "AR Try-on proxy ok <store name>".
  - If you get a 404, the proxy did not reach an existing install. **Stop and report to the owner.**
- [ ] **Step 4:** Open `/apps/try-on/x?redirect=1`. Record whether the browser ends at `/products/does-not-exist` (Shopify passed the 302 through) or whether Shopify followed it server-side.
- [ ] **Step 5:** Record which signals arrive:
  - log `utm_source` and the `referer` header once, after opening the page via a link with `?utm_source=chatgpt.com` and via a link from another site;
  - then remove the log line.
- [ ] **Step 6:** Write the findings (proxy reaches existing installs: yes/no; 302 behaviour; utm/referer available) at the top of this plan under "Spike results", and commit.

### Task 1: Link and source helpers

**Files:**
- Create: `app/shopperLink.js` (shared by server and admin UI; no server-only imports)
- Test: `test/shopperLink.test.js`

**Interfaces:**
- Produces:
  - `TRYON_PROXY_PATH = '/apps/try-on'`
  - `parseTryonSize(value: string|null|undefined): number`
  - `shopperLinkUrl(storeOrigin: string, handle: string, opts?: { size?: number, source?: string }): string`
  - `visitSource({ utmSource?: string|null, referer?: string|null }): string`
  - `isValidHandle(handle: string): boolean`

- [ ] **Step 1: Write the failing tests**
  - `parseTryonSize`:
    - `('1.6')→1.6`
    - `('0.1')→0.5`
    - `('99')→2.5`
    - `('abc')→1`, `('')→1`, `(null)→1`, `('-1')→0.5`, `('1e9')→2.5`
    - `('NaN')→1`
  - `shopperLinkUrl`:
    - `('https://shop.com', 'classic-aviator')` → `'https://shop.com/apps/try-on/classic-aviator'`
    - with `{ size: 1.6, source: 'store' }` → `'https://shop.com/apps/try-on/classic-aviator?size=1.6&utm_source=store'`
    - with `{ size: 1 }` → no `size` param
    - a trailing slash on the origin doesn't double the slash
  - `visitSource`:
    - `{utmSource:'chatgpt.com'}→'chatgpt'`
    - `{utmSource:'store'}→'store'`
    - `{referer:'https://www.perplexity.ai/search?q=x'}→'perplexity'`
    - `{referer:'https://gemini.google.com/app'}→'gemini'`
    - `{referer:'https://www.google.com/'}→'google'`
    - `{referer:'https://claude.ai/chat/1'}→'claude'`
    - `{referer:'https://copilot.microsoft.com/'}→'copilot'`
    - `{referer:'https://www.bing.com/'}→'bing'`
    - `{referer:'https://example.org/'}→'other'`
    - `{}→'direct'`
    - `{utmSource:'chatgpt.com', referer:'https://www.google.com/'}→'chatgpt'` (utm wins)
  - `isValidHandle`:
    - `'classic-aviator'→true`
    - `'Classic'→false`
    - `'{{x}}'→false`
    - `''→false`
    - `'a'.repeat(256)→false`
- [ ] **Step 2:** `npx vitest run test/shopperLink.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement the five exports.
  - Check `gemini.google.com` before `google.`.
  - Match hosts by suffix (`chatgpt.com`, `chat.openai.com`, `perplexity.ai`, `claude.ai`, `copilot.microsoft.com`, `bing.com`).
  - The handle length cap is 255.
- [ ] **Step 4:** Rerun the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(shopper-link): link, size and source helpers`.

### Task 2: Visit counts table and helpers

**Files:**
- Modify: `prisma/schema.prisma` (add the model)
- Create: `prisma/migrations/20261223000000_tryon_page_visits/migration.sql`
- Create: `app/tryonPageVisits.server.js`
- Modify: `app/webhooks.server.js` (`purgeShopData` deletes the shop's visit rows)
- Test: `test/tryonPageVisits.server.test.js`, plus one assertion added to `test/webhooks.server.test.js`

**Interfaces:**
- Produces:
  - model `TryonPageVisit { id String @id @default(uuid()); shop String; day DateTime @db.Date; source String; count Int @default(0); @@unique([shop, day, source]); @@index([shop, day]) }`
  - `recordTryonPageVisit(prisma, { shop: string, source: string, now?: Date, timeoutMs?: number = 300 }): Promise<void>`. Never throws.
  - `tryonPageVisits30d(prisma, shop: string, now?: Date): Promise<{ total: number, bySource: Record<string, number> }>`

- [ ] **Step 1: Write the failing tests** (mock `prisma.tryonPageVisit` with `vi.fn`):
  - `recordTryonPageVisit` upserts on `shop_day_source` with `day` = the UTC midnight of `now`, `create.count = 1` and `update.count = { increment: 1 }`.
  - It resolves (doesn't throw) when `upsert` rejects.
  - It resolves within 400 ms when `upsert` never settles (`timeoutMs` 300).
  - `tryonPageVisits30d` sums `groupBy` rows for days ≥ now−29 days into `{ total, bySource }`.
  - It returns `{ total: 0, bySource: {} }` when the query rejects.
  - `purgeShopData` calls `tryonPageVisit.deleteMany({ where: { shop } })`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Add the model and a hand-written `migration.sql` (CREATE TABLE plus the unique index plus the index, matching the model). Implement the helpers using `Promise.race` against a timer. Add the purge line.
- [ ] **Step 4:** Run `npx prisma generate`, then the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(shopper-link): anonymous daily try-on page visit counts`.

### Task 3: The proxy route and page

**Files:**
- Replace: `app/routes/proxy.try-on.$.jsx` (the spike's body becomes the real loader; the splat is the handle)
- Create: `app/tryonPage.server.js` (the pure Liquid body builder)
- Test: `test/proxyTryon.route.test.js`, `test/tryonPage.server.test.js`

**Interfaces:**
- Consumes:
  - `parseTryonSize`, `visitSource`, `isValidHandle` (Task 1);
  - `recordTryonPageVisit` (Task 2);
  - `hasFreeAccess`, `isServable`, `getShopSubscription`;
  - `authenticate.public.appProxy` and `unauthenticated.admin` from `app/shopify.server`.
- Produces:
  - `loader({ request, params })`.
  - `renderTryonPage({ productGid: string, handle: string, title: string, shop: string, size: number, pathPrefix: string, productUrl: string, appStoreUrl: string }): string`. Liquid source.
  - `liquidSafe(text: string): string`. HTML-escapes, then breaks `{{ }} {% %}` by inserting `&#123;`-style entities.
  - `APP_STORE_URL` constant in `app/tryonPage.server.js`. Confirm the listing handle in the Partner Dashboard or on apps.shopify.com before merging.

- [ ] **Step 1: Write the failing route tests** (mock `authenticate.public.appProxy`, `unauthenticated.admin` returning a `graphql` stub, `db`, and the counting helper):
  - Verification fails → 401.
  - No plan → redirect to `<pathPrefix's store root>/products/<handle>`, counter not called.
  - Plan lookup throws → the same redirect.
  - The handle segment `%7B%7Bshop.email%7D%7D` → redirect to `/`, no Admin call, and the body never contains `{{`.
  - The Admin API returns no product → redirect to `/`.
  - A product with `status != ACTIVE` or no `onlineStoreUrl` → redirect to `/`.
  - The product exists but has no `ProductMapping` for `(shop, productId)` → redirect to the product URL.
  - Happy path:
    - 200 with `Content-Type: application/liquid` and `Cache-Control: private, max-age=0`;
    - the body contains the engine URL with the full GID and `gscale=1.6` for `?size=1.6`;
    - the counter is called once with `source: 'chatgpt'` for `?utm_source=chatgpt.com`.
  - The counter rejects → still 200.
  - Use whatever redirect form the spike recorded (302 or an in-theme `location.replace` page) behind one helper `goTo(url)`.
- [ ] **Step 2: Write the failing page tests**
  - `renderTryonPage` output contains:
    - `Try on {{ product.title }}`, with `{% assign product = all_products["<handle>"] %}` using the validated handle;
    - the iframe with `allow="camera; fullscreen"`;
    - an add-to-cart `<form action="{{ routes.cart_add_url }}">` over the product's variants, limited to `product.metafields["$app:tryon"].variants.value` when set;
    - a back link to the product;
    - `Virtual try-on by AR Try-on` linking to `APP_STORE_URL?utm_source=shopper-tryon&utm_medium=credit`;
    - `<link rel="canonical" href="<productUrl>">`;
    - the JSON-LD from Global Constraints with `target` = the page's own URL.
  - `liquidSafe('{{x}} {% y %} <b>')` contains no `{{`, `{%`, or `<b>`.
  - With `pathPrefix: '/fr/apps/essayer'`, the JSON-LD `target` and every self-link start with `/fr/apps/essayer/`, and none contain `/apps/try-on`.
- [ ] **Step 3:** Run both test files. Expected: FAIL.
- [ ] **Step 4:** Implement.
  - Product lookup: Admin GraphQL `productByIdentifier(identifier: { handle })` → `{ id title handle status onlineStoreUrl }`.
  - Mapping: `prisma.productMapping.findUnique({ where: { shop_productId: { shop, productId } } })`.
  - Source: `visitSource({ utmSource: url.searchParams.get('utm_source'), referer: request.headers.get('referer') })`.
- [ ] **Step 5:** Run the tests. Expected: PASS. Then `npm run lint` and `npm run build`, both clean.
- [ ] **Step 6:** Commit `feat(shopper-link): store-domain try-on page via app proxy`.

### Task 4: Merchant-facing link and visits (admin plus MCP)

**Files:**
- Modify: `app/workspace.server.js` (`loadWorkspace` adds `shopperLink` per mapping and `shopperVisits30d`; the store origin comes from the Admin query `shop { primaryDomain { url } }`, cached for the request)
- Modify: the Workspace product card component that renders a mapping (find it via `sortWorkspaceMappings` consumers in `app/routes/app._index.jsx`): a "Shopper link" row with Copy, plus one visits line
- Modify: `app/mcpTools.server.js`: `list_tryon_products` items gain `shopperLink`; `get_store_status` gains `shopperVisits30d`; descriptions stay descriptive (the existing test forbids naming other tools)
- Test: `test/workspace.server.test.js`, `test/mcpServer.test.js`, `test/workspaceComponents.ui.test.js`

**Interfaces:**
- Consumes: `shopperLinkUrl` (Task 1), `tryonPageVisits30d` (Task 2).
- Produces: `shopperLink: string` on each mapping row and each `list_tryon_products` item; `shopperVisits30d: { total, bySource }` on the workspace payload and on `get_store_status`.

- [ ] **Step 1: Write the failing tests**
  - The workspace payload, with a stubbed primary domain `https://shop.com` and handle `round-black`, has `shopperLink === 'https://shop.com/apps/try-on/round-black'`.
  - `list_tryon_products` returns the same.
  - `get_store_status` includes `shopperVisits30d`.
  - The UI test renders the "Shopper link" text and a Copy button.
  - A mapping with a null `productHandle` gets no link and no Copy button.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Copy uses `navigator.clipboard.writeText`, wired through the React 18 / Polaris event pattern the repo already uses (`onClick` on `s-button` is not reliably delivered; follow the existing Copy patterns or a plain `<button>`).
- [ ] **Step 4:** Run the tests, lint and build. Expected: PASS and clean.
- [ ] **Step 5:** Commit `feat(shopper-link): shopper links and visit counts for merchants`.

### Task 5: Product-page markup (theme extension)

**Files:**
- Modify: `extensions/tryon-button/snippets/tryon_core.liquid`
- Test: `test/tryonShopperLink.test.js` (static checks on the Liquid source, in the style of `test/tryonEmbedSwitch.test.js`)

**Interfaces:**
- Consumes: the path `/apps/try-on` and the param names `size` and `utm_source` (Task 1 values; Liquid can't import them).

- [ ] **Step 1: Write the failing tests** (read the snippet as text):
  - When `tryon_enabled`, the live-try-on control is an `<a class="ar-tryon__open"` whose `href` is built from `shop.url`, `routes.root_url` (with no double slash when it is `/`), `/apps/try-on/` and `product.handle`.
    - It carries `utm_source=store`.
    - It adds `size=` only inside `{% if gscale != 1 %}`.
  - The photo try-on control stays a `<button>`.
  - The script opens the dialog for a click on `a.ar-tryon__open` with `preventDefault()` and `showModal()`.
    - It runs the same iframe-reset logic as today.
    - It handles `keydown` Space on the link.
    - It ignores clicks with Ctrl, Meta, Shift or a middle button, so open-in-new-tab reaches the page.
  - CSS keeps the control's look: `text-decoration: none`, `color` as the button, `cursor: pointer`, `display` unchanged.
  - A `<script type="application/ld+json">` with `"ViewAction"` appears only inside `{% if placement == 'embed' %}` and outside `request.design_mode`. Its `@id` is `{{ shop.url }}{{ product.url }}#product` and its JSON strings use `| json`.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement the snippet changes. Run the existing storefront tests too: `npx vitest run test/tryon*.test.js`. Expected: all PASS. Dedupe, placement, embed switch, variant scope and available-button behaviour must be unchanged.
- [ ] **Step 4:** Commit `feat(shopper-link): try-on link and JSON-LD on product pages`.

### Task 6: Privacy policy and public docs

**Files:**
- Modify: `app/routes/privacy.jsx` (`UPDATED` = the release date)
- Modify, outside the repo with no git, back up first: `D:\AR Sunglasses\zendo-site\guides\ai-assistant-mcp\index.html` (one paragraph on shopper links) and `D:\AR Sunglasses\zendo-site\public\llms.txt` (one bullet)
- Test: `test/privacyPage.test.js` (new, static text)

- [ ] **Step 1: Failing test.** The privacy source contains exactly:
  - "Daily counts of how many times each store's try-on page was opened, grouped by where the visit came from (for example an AI assistant or the store's own product page). These counts contain no information about any individual shopper."
  - "beyond these anonymous daily counts".
- [ ] **Step 2:** Implement the policy text. Run the test. Expected: PASS.
- [ ] **Step 3:** Commit `docs(privacy): anonymous try-on page visit counts`.
- [ ] **Step 4:** Update the zendo-site guide and llms.txt. Deploying them waits until after Task 7 is live.

### Task 7: Release

- [ ] **Step 1:** Open the PR. After the owner says merge, wait for the Vercel production deploy (READY).
- [ ] **Step 2:** The owner (or the Neon tool, after the owner's OK) applies `20261223000000_tryon_page_visits` to the shared Neon DB. Verify the table exists.
- [ ] **Step 3:** Run `shopify app deploy --allow-updates`. This ships the theme extension.
- [ ] **Step 4: Dev store checks.**
  - `/apps/try-on/round-black` renders in the theme.
  - The camera works on a phone.
  - `?utm_source=chatgpt.com` adds a `chatgpt` row.
  - An unknown handle redirects.
  - The product page's Try-on still opens the dialog, and its link opens the full page in a new tab.
  - The Google Rich Results test reads the `ViewAction`.
- [ ] **Step 5:** Deploy zendo-site (`npx vercel deploy --prod --yes --scope ramyysameh`) and ping IndexNow.
- [ ] **Step 6:** Update `merchant-mcp-server.md` memory.

## Spike results

(Filled in by Task 0.)
