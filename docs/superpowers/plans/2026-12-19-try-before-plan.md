# Try Before You Choose a Plan — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unpaid shops use the admin, get one free AI model (one photo set, up to 3 "Try again"), map it to one product and preview it on a phone; choosing a plan is the step that publishes to the storefront.

**Architecture:** A "Preview" pseudo-plan (product limit 1, AI allowance 1) stands in for "no subscription" in every admin gate, so existing limit code keeps working. A `FreeModelClaim` row (never purged) pins the one free photo set per shop domain. Phone previews carry an HMAC token that `api.tryon-config` accepts in place of a subscription; storefront gates are untouched.

**Tech Stack:** React Router 7 (Shopify app template), Prisma + Postgres (Neon), Polaris web components (`s-*`), Vitest, Vite-built engine (`main.js` → `apps/shopify-app/public/tryon`).

**Spec:** `docs/superpowers/specs/2026-12-19-try-before-plan-design.md`

All paths below are relative to `apps/shopify-app/` unless they start with `../../`.
Run tests from `apps/shopify-app`: `npx vitest run <file>`.

## Global Constraints

- One free AI model per shop domain, ever: one photo set = first run + up to `LIMITS.retries` (3) merchant retries; ceiling 4 runs / 8 OpenAI calls.
- A run ending `failed` with `error: 'start_failed'` gives the free model back; runs that reached OpenAI count.
- Unpaid shops: product limit **1**; may upload own GLB; mapping it uses the slot.
- Storefront (`api.tryon-available`, `api.photo-tryon`, `api.tryon-config` without a valid token) unchanged: unpaid → no try-on.
- `?src=preview` alone never bypasses billing. Preview token TTL **24 h**, bound to shop + productId, HMAC-SHA256 with `SHOPIFY_API_SECRET`.
- Token-served config responses: `Cache-Control: private, no-store`; never call `recordTryonSeen`.
- Unknown plan names still fail closed to 0. Only *no active subscription* maps to Preview.
- `FreeModelClaim` is NOT deleted by `purgeShopData` (shop domain + timestamps only, abuse prevention).
- Engine changes ship only after `npm run build:engine` (repo root) and committing `apps/shopify-app/public/tryon`.
- Polaris `s-*` + React 18: no `onChange`/custom handlers on `s-*` elements; follow `TopLevelAdminAction` for top-level navigation.
- Copy: free model "Your first 3D model is free"; refusal "Your free 3D model is used. Choose a plan to create more models."; final step "Choose a plan to go live".

## Review Focus

1. **Lapsed paid shop** (had plan, cancelled) opens the admin → sees its existing mappings/models, can't add a 2nd product, free model counts as used if it ever had a non-`start_failed` generation. Tests: Task 2 (`refuses a new set for a shop with earlier generations`), Task 3 (`loads workspace with existing mappings for an unpaid shop`).
2. **Token misuse**: a token for product A used on product B, another shop's token, an expired token, a tampered signature → 402. Tests: Task 4.
3. **Double-click / two tabs** starting the free model at once → exactly one photo set claimed. Test: Task 2 (`second new set is refused while the first is in flight`).
4. **Merchant subscribes mid-flow** → setup switches to the paid 3 steps with progress kept (model saved + mapped ⇒ lands on "Turn on try-on in your store"). Test: Task 5.
5. **App Store reviewer with no plan** opens the app → a real page renders (no redirect loop, no blank 200). Test: Task 3 (`app loader returns no pricing redirect`).

---

### Task 1: Preview plan tier in billing

**Files:**
- Modify: `app/billing.server.js`
- Test: `test/billing.server.test.js`

**Interfaces:**
- Produces: `export const PREVIEW_PLAN = 'Preview'`; `PLAN_LIMITS.Preview = 1`; `AI_MODEL_ALLOWANCE.Preview = 1`; `export async function getAdminPlan(admin, shop): Promise<{ planName: string, paid: boolean }>` — `planName` is the active plan or `PREVIEW_PLAN`; `paid` is `Boolean(activePlan)`.

- [ ] **Step 1: Write failing tests** in `test/billing.server.test.js`:

```js
it('Preview tier allows one product and one AI model', () => {
  expect(planLimit(PREVIEW_PLAN)).toBe(1)
  expect(aiModelAllowance(PREVIEW_PLAN)).toBe(1)
})
it('getAdminPlan maps no subscription to Preview, unpaid', async () => {
  const admin = { graphql: async () => new Response(JSON.stringify({ data: { currentAppInstallation: { activeSubscriptions: [] } } })) }
  expect(await getAdminPlan(admin, 'nosub.myshopify.com')).toEqual({ planName: 'Preview', paid: false })
})
it('getAdminPlan keeps an active plan, paid', async () => {
  const admin = { graphql: async () => new Response(JSON.stringify({ data: { currentAppInstallation: { activeSubscriptions: [{ name: 'Growth', status: 'ACTIVE', lineItems: [] }] } } })) }
  expect(await getAdminPlan(admin, 'paid.myshopify.com')).toEqual({ planName: 'Growth', paid: true })
})
it('unknown plan names still fail closed', () => {
  expect(planLimit('Mystery')).toBe(0)
})
```

- [ ] **Step 2:** `npx vitest run test/billing.server.test.js` → FAIL (`PREVIEW_PLAN`/`getAdminPlan` undefined).
- [ ] **Step 3: Implement** the constants and `getAdminPlan` (wraps `getActivePlanName`). Comment on `PLAN_LIMITS`: Preview is never a Shopify plan name; it is what "no subscription" means in the admin, and it never makes a shop servable (storefront reads `ShopSubscription`).
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(billing): Preview tier for shops with no plan`.

---

### Task 2: The one free model (claim table + generation rule)

**Files:**
- Create: `prisma/migrations/20261219000000_free_model_claim/migration.sql`
- Modify: `prisma/schema.prisma`, `app/generations.server.js`, `app/routes/api.generations.jsx` (error code table only), `app/webhooks.server.js` (comment only), `test/helpers/fakePrisma.js`
- Test: `test/generations.server.test.js`, `test/purgeShopData.generations.test.js`

**Interfaces:**
- Consumes: `PREVIEW_PLAN` (Task 1).
- Produces: Prisma model `FreeModelClaim { shop String @id, photoSetId String, claimedAt DateTime @default(now()), consumedAt DateTime? }`; error code `FREE_MODEL_USED` (HTTP 402, message per Global Constraints); `assertCanStartGeneration(prisma, shop, now, planName, { photoSetId } = {})` — new optional 5th arg.

Rules (all inside the existing per-shop advisory-lock transaction in `createGeneration`):
- `planName === PREVIEW_PLAN` and **retry** (`photoSetId` given): allowed only if `claim?.photoSetId === photoSetId`, else `FREE_MODEL_USED`. Existing `RETRY_LIMIT` caps the set at 4 rows.
- `planName === PREVIEW_PLAN` and **new set**: `FREE_MODEL_USED` if `claim?.consumedAt`, or if the shop has any `ModelGeneration` that is not (`status === 'failed' && error === 'start_failed'`) (filter in JS after `findMany({ where: { shop } })` — fake Prisma has no `NOT`). Otherwise create the row, then `freeModelClaim.upsert({ where: { shop }, create: { shop, photoSetId }, update: { photoSetId, consumedAt: null } })`.
- Allowance check (`assertAllowanceLeft`) still runs for Preview, so a saved free model blocks retries.
- `startRow` success: `prisma.freeModelClaim.updateMany({ where: { shop: generation.shop, photoSetId: generation.photoSetId, consumedAt: null }, data: { consumedAt: now } })`.
- Pre-insert callers (`presign-photos`, `create-from-product`, `create-from-products`) call the guard with no `photoSetId` ⇒ new-set rule. Add `FREE_MODEL_USED` to `PRE_INSERT_CODES` and `START_LIMIT_CODES` so a bulk request stops after the first refusal and deletes the remaining imported photos.

- [ ] **Step 1: Add the model + migration** (`CREATE TABLE "FreeModelClaim" ("shop" TEXT PRIMARY KEY, "photoSetId" TEXT NOT NULL, "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "consumedAt" TIMESTAMP(3));`). Add a `freeModelClaim` delegate to `createFakePrisma()` (`findUnique({where:{shop}})`, `upsert`, `updateMany`, plus `rows` for assertions) and expose it on the fake client, including inside `$transaction`.
- [ ] **Step 2: Write failing tests** in `test/generations.server.test.js` (startGeneration mocked as the file already does):
  - `Preview shop can start one new photo set and it claims it` — `createGeneration(..., { planName: 'Preview' })` resolves; `prisma.freeModelClaim.rows[0]` has that `photoSetId`, `consumedAt` set after a successful start.
  - `Preview shop can retry its free set up to 3 times` — three `retryOf` calls succeed (parent moved to `failed`/`ready` between calls); the 4th throws `RETRY_LIMIT`.
  - `second new set is refused while the first is in flight` → `FREE_MODEL_USED`.
  - `start_failed first run gives the free model back` — startGeneration rejects; a new set then succeeds.
  - `refuses a new set for a shop with earlier generations` — seed a `saved` row, no claim → `FREE_MODEL_USED`.
  - `consumed claim refuses a new set even after generations are purged` — claim `{consumedAt: new Date()}`, no generation rows → `FREE_MODEL_USED`.
  - `paid plans are unaffected` — `planName: 'Starter'` starts two sets.
- [ ] **Step 3: Write failing test** in `test/purgeShopData.generations.test.js`: `does not delete the free model claim` — fake client with a `freeModelClaim` table holding the shop; after `purgeShopData`, the row remains.
- [ ] **Step 4:** `npx vitest run test/generations.server.test.js test/purgeShopData.generations.test.js` → new tests FAIL.
- [ ] **Step 5: Implement** the rules above; add `FREE_MODEL_USED: 402` to the route's status map and the message to `MESSAGES`. In `webhooks.server.js` add a comment above the delete list: why `FreeModelClaim` is intentionally kept.
- [ ] **Step 6:** same command → PASS; then `npx prisma validate`.
- [ ] **Step 7: Commit** `feat(ai): one free model per shop for unpaid shops`.

---

### Task 3: Open the admin to unpaid shops

**Files:**
- Modify: `app/routes/app.jsx`, `app/routes/api.generations.jsx` (`requestContext`), `app/routes/api.model-upload.jsx`, `app/productActions.server.js`, `app/routes/app.models.jsx` (both gates, lines ~63 and ~94), `app/workspace.server.js` (`loadWorkspace`), `app/routes/app._index.jsx` (loader: `aiModels`, pass `paid`)
- Test: `test/apiGenerations.route.test.js`, `test/apiModelUpload.route.test.js`, `test/productActions.server.test.js`, `test/appIndex.loader.test.js`, `test/appNavigation.ui.test.js`

**Interfaces:**
- Consumes: `getAdminPlan`, `PREVIEW_PLAN` (Task 1); `FREE_MODEL_USED` (Task 2).
- Produces: workspace loader data gains `paid: boolean` and `pricingUrl: string` (always set, from `pricingUrlFor(shop)`); `usage.planName` is `'Preview'` for unpaid shops. `app.jsx` loader returns `{ apiKey }` only — no `pricingUrl`.

- [ ] **Step 1: Write failing tests:**
  - `apiGenerations.route.test.js`: `unpaid shop can start its free model (no 402)`; `unpaid shop's second set gets 402 FREE_MODEL_USED with the free-model message`.
  - `apiModelUpload.route.test.js`: `unpaid shop can presign an upload`.
  - `productActions.server.test.js`: `unpaid shop can map one product`; `unpaid shop's second new product is refused with the plan-limit error`; `re-mapping the same product is allowed`.
  - `appIndex.loader.test.js`: `loads workspace with existing mappings for an unpaid shop` (mapping rows present → returned, `paid: false`, `usage.limit === 1`); `app loader returns no pricing redirect` (import `loader` from `app.jsx`, no active subscription → result has no `pricingUrl`).
  - `appNavigation.ui.test.js`: nav renders for an unpaid shop (no "Choose a plan" welcome page).
- [ ] **Step 2:** run those five files → new tests FAIL.
- [ ] **Step 3: Implement:** replace each `if (!activePlan) return …402/'Choose a plan'` with `const { planName, paid } = await getAdminPlan(admin, shop)` and use `planName`. Remove the welcome/pricing branch and its `useEffect` from `app.jsx` (its rationale comment for the plain `<a target="_top">` fallback moves to the new "Choose a plan" control in Task 5). `loadWorkspace` stops returning `emptyWorkspace` for unpaid shops.
- [ ] **Step 4:** same files → PASS; then full `npx vitest run` → PASS (fix any test that asserted the old 402/redirect, updating it to the new behaviour, not deleting it).
- [ ] **Step 5: Commit** `feat(admin): unpaid shops can use the admin on the Preview tier`.

---

### Task 4: Signed phone-preview links

**Files:**
- Create: `app/previewToken.server.js`
- Modify: `app/adminLinks.server.js` (`previewUrl`), `app/workspace.server.js` (sign per mapping), `app/routes/api.tryon-config.jsx`, `../../main.js` (forward `pt`), built engine under `public/tryon/` (regenerated)
- Test: `test/previewToken.server.test.js` (new), `test/adminLinks.server.test.js`, `test/tryonConfig.billing.test.js`

**Interfaces:**
- Produces: `signPreviewToken({ shop, productId, now = Date.now(), ttlMs = 86_400_000, secret = process.env.SHOPIFY_API_SECRET }): string` (format `<expMs>.<base64url HMAC-SHA256 of "shop|productId|expMs">`); `verifyPreviewToken(token, { shop, productId, now = Date.now(), secret }): boolean` (constant-time compare via `crypto.timingSafeEqual`, false on any malformed input or missing secret); `previewUrl({ engineUrl, shop, productId, gscale, token })` sets `pt` when `token` given.

- [ ] **Step 1: Write failing tests** `test/previewToken.server.test.js` (secret `'s3cret'`): valid round-trip → true; other `productId` → false; other `shop` → false; `now` past exp → false; flipped signature char → false; `'garbage'`, `''`, `undefined` → false; no secret → sign throws, verify false.
- [ ] **Step 2: Write failing tests** in `test/tryonConfig.billing.test.js` (set `process.env.SHOPIFY_API_SECRET` in the file): `unpaid shop + valid pt → 200 with Cache-Control "private, no-store"`; `unpaid shop + src=preview without pt → 402`; `unpaid shop + pt for another product → 402`; `paid shop response is unchanged (no private header)`. In `adminLinks.server.test.js`: `previewUrl adds pt when a token is given`.
- [ ] **Step 3:** run the three files → FAIL.
- [ ] **Step 4: Implement** token module; in `api.tryon-config` evaluate the token only when the shop is not servable; a token-served response skips `recordTryonSeen` (it always carries `src=preview`) and sets the private header. `loadWorkspace` passes `token: signPreviewToken({ shop, productId: mapping.productId })` for every shop (harmless for paid ones). In `main.js`: `const previewToken = params.get('pt') || undefined` and append `&pt=…` to the config fetch next to `srcParam`.
- [ ] **Step 5:** run the three files → PASS. Then from repo root `npm run build:engine` and confirm the built bundle contains `pt=`: `grep -l "pt=" apps/shopify-app/public/tryon/assets/*.js`.
- [ ] **Step 6: Commit** (source + rebuilt `public/tryon`) `feat(preview): signed preview links work before a plan is chosen`.

---

### Task 5: Unpaid setup steps and messaging in the Workspace

**Files:**
- Modify: `app/workspaceState.js` (`setupSteps`, `workspaceGuide`, `withEmbedActive`), `app/workspace.server.js` (pass `paid`), `app/components/SetupSteps.jsx`, `app/components/PlanUsage.jsx`, `app/routes/app._index.jsx` (props; QR panel shown at the "Try it on" step)
- Test: `test/setupSteps.test.js`, `test/setupSteps.ui.test.js`, `test/planUsage.ui.test.js`, `test/appIndex.workspace.test.js`

**Interfaces:**
- Consumes: loader `paid`, `pricingUrl` (Task 3); mapping `previewUrl`/`qr` (Task 4).
- Produces: `setupSteps({ assets, mappings, storeLive, paid = true })`. Unpaid → 4 steps with ids/titles `pick` "Pick a product", `create` "Create its 3D model (free)", `try` "Try it on", `plan` "Choose a plan to go live"; done flags: `pick` = any asset or mapping exists (the product is picked inside Create with AI, so steps 1–2 usually complete together), `create` = a ready asset or mapping, `try` = a mapping exists (builder's call from spec: completes on mapping), `plan` never done while unpaid. Paid → today's 3 steps unchanged. `workspaceGuide({ assets, mappings, usage, paid = true })` adds, when `!paid` and a mapping exists, `{ kind: 'setup', title: 'Choose a plan to go live', detail: 'Shoppers see try-on once you have a plan.', action: { id: 'plans', href: usage.pricingUrl, label: 'Choose a plan' } }`.

- [ ] **Step 1: Write failing tests:**
  - `setupSteps.test.js`: `unpaid shop starts at pick with four steps`; `unpaid shop with a mapped model is on "Choose a plan to go live"` (states `['done','done','done','current']`); `paid shop keeps the three steps` (existing tests stay green); `subscribing mid-flow keeps progress` — same assets/mappings with `paid: true` → `['done','done','current']`.
  - `setupSteps.ui.test.js`: unpaid at `plan` step renders heading "Get try-on live in 4 steps" and a "Choose a plan" control using `TopLevelAdminAction`, plus the plain `<a href={pricingUrl} target="_top">Open plans</a>` fallback; unpaid at `create` renders "Your first 3D model is free".
  - `planUsage.ui.test.js`: Preview usage shows "Free preview" instead of a plan meter and "Choose a plan" link; after the free model is used, shows "Your free 3D model is used. Choose a plan to create more models."
  - `appIndex.workspace.test.js`: at the unpaid `try` step the `PreviewPanel` (QR) renders for the mapped product.
- [ ] **Step 2:** run the four files → FAIL.
- [ ] **Step 3: Implement.** `withEmbedActive` must keep `paid` when rebuilding `setup`/`guide` (embed switched on by an unpaid shop does NOT complete `plan`).
- [ ] **Step 4:** same files → PASS; full `npx vitest run` → PASS; `npm run lint` clean.
- [ ] **Step 5: Commit** `feat(workspace): four-step try-first setup for unpaid shops`.

---

### Task 6: Verify on the dev store

No code. Needs the branch deployed to a preview/production build; **ask the owner before deploying** (outward-facing).

- [ ] **Step 1:** `npx prisma migrate deploy` against the target DB (owner OK first), deploy, `shopify app deploy --allow-updates` only if extensions changed (they should not).
- [ ] **Step 2:** On the dev store with no subscription: open app → Workspace with 4 steps (no pricing redirect) → pick product → Create with AI → model ready → save → QR scan on phone → glasses on face.
- [ ] **Step 3:** Product page on the storefront shows **no** try-on button; `curl "<app>/api/tryon-config?shop=<dev>&productId=<gid>&src=preview"` → 402.
- [ ] **Step 4:** Start a second photo set → refused with the free-model message. Choose a plan → steps switch to 3 with "Turn on try-on in your store" current → enable embed → storefront button appears.
- [ ] **Step 5:** Report results with screenshots; record outcome in memory.
