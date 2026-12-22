# Shopper Try-on Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Revised 2026-12-22 after the Task 0 spike:** an app proxy needs the `write_app_proxy` scope, which every installed store would have to approve. The owner chose to host the page on our own domain (spec section "Revision: our own domain"). Task 0 is done. Tasks 1–2 are done and still valid. Tasks 3–7 below are the revised versions.

**Goal:** Every try-on product on a paying store gets a public try-on page at `https://ar-sunglasses-tryon.vercel.app/try/<store>/<handle>`. Product pages point agents at it (JSON-LD plus a real link). Visits are counted anonymously, and merchants can copy the link.

**Architecture:**
- A public React Router route `try.$store.$handle.jsx` on our Vercel app. It checks install, plan, product and mapping, counts the visit, and server-renders our own try-on page, with "Buy at <store>" going to the store's cart permalink.
- The theme app extension (`tryon_core.liquid`) adds the JSON-LD (embed placement only) and turns the Try-on control into a link that still opens the dialog.
- Shared pure helpers build links and classify sources. One new Prisma table holds daily counts.

**Tech Stack:**
- React Router 7 on Vercel (fra1), `@shopify/shopify-app-react-router`, Prisma on Neon.
- Theme app extension (Liquid), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-shopper-tryon-link-design.md` (approved 2026-12-22). Read it first.

All paths below are relative to `apps/shopify-app/` unless they start with `docs/` or `zendo-site/`.

## Global Constraints

- **Page URL:** `https://ar-sunglasses-tryon.vercel.app/try/<store>/<handle>`, where `<store>` is the myshopify subdomain (shop = `<store>.myshopify.com`). Route file `app/routes/try.$store.$handle.jsx`. Public, with no Shopify auth. No app proxy, no new scope.
- **Plan rule:** `hasFreeAccess(shop) || isServable(await getShopSubscription(db, shop), now)` (from `app/billing.server.js`). A lookup failure means no camera.
- **Engine URL:** `https://ar-sunglasses-tryon.vercel.app/tryon/index.html?shop=<shop>&productId=<full Product GID>&gscale=<size>`, with `allow="camera; fullscreen"`. Never a numeric id. Never a `model=` taken from a link.
- **Size:** query param `size`, clamped to 0.5–2.5. Missing or invalid means 1.
- **Exact copy:**
  - Credit text: `Virtual try-on by AR Try-on`.
  - JSON-LD: `"@type": "ViewAction"`, `"name": "Virtual try-on with your camera"`, `"description": "See this frame on your own face, live, in the browser. No app needed."`, `"provider": { "@type": "Organization", "name": "AR Try-on by Zendo Labs", "url": "https://zendolabs.org/ar-try-on/" }`.
  - Page heading: `Try on <title> from <store name>`. Not-available heading: `Try-on isn't available right now`.
  - Buy button: `Buy at <store name>` → `<primaryDomain url>/cart/<numeric variant id>:1`.
- **Credit link:** the Shopify App Store listing plus `?utm_source=shopper-tryon&utm_medium=credit`. The product page's own button link adds `utm_source=store`.
- **Visit counting:**
  - `source` buckets: `chatgpt`, `perplexity`, `gemini`, `claude`, `copilot`, `google`, `bing`, `store`, `direct`, `other`.
  - Store only `shop`, `day` (UTC date), `source` and `count`.
  - Upsert timeout 300 ms; errors are swallowed; only rendered pages count.
- **Input safety:**
  - `<store>` must match `^[a-z0-9][a-z0-9-]*$`, and the handle must pass `isValidHandle`. Anything else → 404.
  - An uninstalled shop (no offline session row) → 404, with no Admin API call.
  - All text renders through React (escaped). Never `dangerouslySetInnerHTML`, except the JSON-LD script, which must be `JSON.stringify` output with `<` escaped as `\u003c`.
- **Database:** the migration is applied by the Vercel build itself (the build command deploys pending migrations), never by hand; a manual apply would break the next build. Preview builds also run it against the shared Neon DB, so opening the PR applies this additive table. Don't run any migration command from the shell; a local hook blocks it.
- **Deploy:** Vercel deploys on merge to `main`. `shopify app deploy --allow-updates` ships the theme extension (Task 5). It must NOT contain `[app_proxy]`.

## Review Focus

1. **A crafted URL tries to inject markup** (e.g. `/try/%3Cscript%3E/x`, `/try/gripz-co/%22%3E%3Cimg`, a product title containing `</script>`). It must give a 404 or escaped text. The JSON-LD script must never close early. *Test in Task 3.*
2. **An old saved link whose product was renamed, unpublished or unmapped, or whose store uninstalled or stopped paying,** must show the not-available page with a working link, never the camera with the default model. *Test in Task 3.*
3. **A garbage `size` value** (`abc`, `99`, `-1`, `1e9`, empty) must give 1 or the clamped value, never NaN in the engine URL. *Test in Task 1 (done) and Task 3.*
4. **The database is down while counting, or during the plan lookup**: counting failure still renders the page; a plan-lookup failure shows the not-available page (no camera) instead of a 500. *Test in Task 2 (done) and Task 3.*
5. **Someone hammering `/try/<random>/<random>`** must not turn into Admin API calls: unknown stores 404 before any Admin call, and repeat views of one product within 60 s reuse the cached lookup. *Test in Task 3.*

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

### Task 3: The try-on page on our domain

**Files:**
- Create: `app/routes/try.$store.$handle.jsx` (loader, meta, component)
- Create: `app/tryonPage.server.js` (`loadTryonPage`, the loader's logic, testable without the router; plus the 60 s in-memory product cache)
- Modify: `app/shopperLink.js` (from Task 1): `shopperLinkUrl` now builds the our-domain URL (see Interfaces). Remove `TRYON_PROXY_PATH`. Update its tests.
- Test: `test/tryonPage.server.test.js`, `test/tryPage.route.test.js`, `test/shopperLink.test.js`

**Interfaces:**
- Consumes:
  - `parseTryonSize`, `visitSource`, `isValidHandle` (Task 1);
  - `recordTryonPageVisit` (Task 2; pass only `visitSource()` output);
  - `hasFreeAccess`, `isServable`, `getShopSubscription` (`app/billing.server.js`);
  - `unauthenticated.admin` (`app/shopify.server`);
  - `db` (`app/db.server`): `session.findFirst({ where: { shop, isOnline: false } })` for the install check, and `productMapping.findUnique({ where: { shop_productId: { shop, productId } } })`.
- Produces:
  - `TRY_PAGE_ORIGIN = 'https://ar-sunglasses-tryon.vercel.app'` and `shopperLinkUrl(shop: string, handle: string, opts?: { size?, source? }): string` in `app/shopperLink.js`. `shop` is a `*.myshopify.com` domain, giving `${TRY_PAGE_ORIGIN}/try/<subdomain>/<handle>[?size=…][&utm_source=…]`. It throws a TypeError on an invalid shop or handle. It keeps Task 1's size and utm rules.
  - `loadTryonPage({ db, store, handle, searchParams, referer, now, adminFor? }): Promise<{ status: 404 } | { status: 200, kind: 'unavailable', storeName?, linkUrl } | { status: 200, kind: 'tryon', shop, storeName, title, imageUrl, imageAlt, productGid, onlineStoreUrl, cartBase, variants: [{ id, numericId, title }], size, pageUrl }>`. `adminFor(shop)` defaults to `unauthenticated.admin`, which the tests inject.
  - `clearTryonPageCache()` for tests.

- [ ] **Step 1: Write the failing `shopperLink` test changes**
  - `shopperLinkUrl('gripz-co.myshopify.com', 'classic-aviator')` → `'https://ar-sunglasses-tryon.vercel.app/try/gripz-co/classic-aviator'`.
  - With `{ size: 1.6, source: 'store' }` it appends `?size=1.6&utm_source=store`.
  - `'evil.com'`, `'a.myshopify.com.evil.com'`, `'"><x.myshopify.com'` all throw a TypeError.
  - The old origin-based cases are removed.
- [ ] **Step 2: Write the failing `loadTryonPage` tests** (fake `db`, an injected `adminFor` returning a `graphql` stub, fake timers for `now`):
  - `store: 'Bad!'` or handle `'{{x}}'` → `{ status: 404 }`, no db or admin call.
  - No offline session → 404, no admin call.
  - No plan → `kind: 'unavailable'` with `linkUrl` `https://<store>.myshopify.com/products/<handle>`.
  - The plan lookup throws → the same.
  - The Admin API returns no product, a `DRAFT` product, or a null `onlineStoreUrl` → `unavailable` with `linkUrl` `https://<store>.myshopify.com/`.
  - No mapping → `unavailable` with `linkUrl` = `onlineStoreUrl`.
  - Happy path → `kind: 'tryon'`:
    - `productGid` is the full GID, `storeName` comes from `shop.name`, `cartBase` from `primaryDomain.url`;
    - `variants` are only available ones, filtered by the mapping's non-empty `variantIds`, with `numericId` the trailing digits;
    - `size` comes from `?size=` (`99` → 2.5);
    - `pageUrl` = `shopperLinkUrl(shop, handle)`.
  - The counter is called once with `{ shop, source: 'chatgpt' }` for `?utm_source=chatgpt.com`, and never on 404 or unavailable.
  - The counter rejects → still `kind: 'tryon'`.
  - Two calls within 60 s for the same shop and handle make one Admin product query; after 61 s, two.
- [ ] **Step 3: Write the failing route and render tests** (`test/tryPage.route.test.js`, mocking `../app/tryonPage.server.js`). The rendered output:
  - Loader `status: 404` → a thrown 404 `Response`.
  - `tryon` →
    - a `Cache-Control: private, no-store` header;
    - the component renders `Try on <title> from <store name>`;
    - an iframe whose `src` is `/tryon/index.html?shop=<shop>&productId=<encoded GID>&gscale=<size>`, with `allow="camera; fullscreen"`;
    - one `<option>` per variant;
    - "Buy at <store name>" linking to `<cartBase>/cart/<numericId>:1` (updating on variant change);
    - "View product" → `onlineStoreUrl`;
    - the credit link from Global Constraints.
  - `meta` → the title `Try on <title> | <store name>`, the description, and canonical = `onlineStoreUrl`.
  - JSON-LD: a `Product` node with `potentialAction` (Global Constraints copy, `target` = `pageUrl`). A title of `</script><b>` appears in the JSON-LD only as `\u003c/script>`.
  - `unavailable` → the heading `Try-on isn't available right now`, a link to `linkUrl`, no iframe.
- [ ] **Step 4:** Run all three test files. Expected: FAIL.
- [ ] **Step 5:** Implement.
  - Admin query: one `graphql` call with `productByIdentifier(identifier: { handle: $handle }) { id title status onlineStoreUrl featuredImage { url altText } variants(first: 100) { nodes { id title availableForSale } } }` and `shop { name primaryDomain { url } }`.
  - Source: `visitSource({ utmSource: searchParams.get('utm_source'), referer })`.
  - The page uses a small scoped `<style>` and no Polaris (it is a public page, not the embedded admin), works on a phone first, and makes the iframe fill most of the viewport height.
- [ ] **Step 6:** Run the tests. Expected: PASS. Then `npm run lint` (no new errors) and `npm run build`.
- [ ] **Step 7:** Commit `feat(shopper-link): public try-on page on our domain`.

### Task 4: Merchant-facing link and visits (admin plus MCP)

**Files:**
- Modify: `app/workspace.server.js` (`loadWorkspace` adds `shopperLink` per mapping, built with `shopperLinkUrl(shop, productHandle)` and `null` when it throws or the handle is null, plus `shopperVisits30d`)
- Modify: the Workspace product card component that renders a mapping (find it via `sortWorkspaceMappings` consumers in `app/routes/app._index.jsx`): a "Shopper link" row with Copy, plus one visits line
- Modify: `app/mcpTools.server.js`: `list_tryon_products` items gain `shopperLink`; `get_store_status` gains `shopperVisits30d`; descriptions stay descriptive (the existing test forbids naming other tools)
- Test: `test/workspace.server.test.js`, `test/mcpServer.test.js`, `test/workspaceComponents.ui.test.js`

**Interfaces:**
- Consumes: `shopperLinkUrl(shop, handle)` (as revised in Task 3; it throws on bad input, so catch it), `tryonPageVisits30d` (Task 2).
- Produces: `shopperLink: string | null` on each mapping row and each `list_tryon_products` item; `shopperVisits30d: { total, bySource }` on the workspace payload and on `get_store_status`.

- [ ] **Step 1: Write the failing tests**
  - The workspace payload for shop `ar-tryon-dev-xbqbnjhd.myshopify.com` and handle `round-black` has `shopperLink === 'https://ar-sunglasses-tryon.vercel.app/try/ar-tryon-dev-xbqbnjhd/round-black'`.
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
- Consumes: the URL shape `<app_origin>/try/<subdomain>/<handle>` and the param names `size` and `utm_source` (Task 1/3 values; Liquid can't import them).

- [ ] **Step 1: Write the failing tests** (read the snippet as text):
  - When `tryon_enabled`, the live-try-on control is an `<a class="ar-tryon__open"` whose `href` is built from the existing `app_origin` constant, `/try/`, `shop.permanent_domain | remove: '.myshopify.com'`, `/` and `product.handle`.
    - It carries `utm_source=store`.
    - It adds `size=` only inside `{% if gscale != 1 %}`.
  - The photo try-on control stays a `<button>`.
  - The script opens the dialog for a click on `a.ar-tryon__open` with `preventDefault()` and `showModal()`.
    - It runs the same iframe-reset logic as today.
    - It handles `keydown` Space on the link.
    - It ignores clicks with Ctrl, Meta, Shift or a middle button, so open-in-new-tab reaches the page.
  - CSS keeps the control's look: `text-decoration: none`, `color` as the button, `cursor: pointer`, `display` unchanged.
  - A `<script type="application/ld+json">` with `"ViewAction"` appears only inside `{% if placement == 'embed' %}` and outside `request.design_mode`. Its `@id` is `{{ shop.url }}{{ product.url }}#product`, its `target` is the same URL as the link's href without `utm_source`, and its JSON strings use `| json`.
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
- [ ] **Step 2:** After the production deploy is READY, verify read-only that the `TryonPageVisit` table exists; never apply the migration by hand (the Vercel build runs it). Note: preview builds also run it against the shared Neon DB, so opening the PR applies this additive table.
- [ ] **Step 3:** Run `shopify app deploy --allow-updates`, after the owner's go-ahead. This ships the theme extension. Confirm `shopify.app.toml` has no `[app_proxy]`.
- [ ] **Step 4: Dev store checks.**
  - `https://ar-sunglasses-tryon.vercel.app/try/ar-tryon-dev-xbqbnjhd/round-black` renders the page.
  - The camera works on a phone.
  - "Buy at" lands in the store's cart with the variant.
  - `?utm_source=chatgpt.com` adds a `chatgpt` row.
  - An unknown handle and an unknown store give 404.
  - The product page's Try-on still opens the dialog, and its link opens the full page in a new tab.
  - The Google Rich Results test reads the `ViewAction`.
- [ ] **Step 5:** Deploy zendo-site (`npx vercel deploy --prod --yes --scope ramyysameh`) and ping IndexNow.
- [ ] **Step 6:** Update `merchant-mcp-server.md` memory.

## Spike results

- 2026-12-22: #67 merged and deployed to Vercel. Then `shopify app deploy --allow-updates` failed with "Version couldn't be created. This app has an app proxy, so it must request `write_app_proxy` as a required access scope and stores must approve it … Stores that already have the app installed need to approve the scope." No version reached stores.
- #68 reverted the spike, because `[app_proxy]` on main breaks every app deploy.
- Owner decision: host the page on our own domain. The redirect and referer checks were never run, because the proxy never went live. On our own domain, the browser's `Referer` reaches our route directly, so `visitSource` gets it.
