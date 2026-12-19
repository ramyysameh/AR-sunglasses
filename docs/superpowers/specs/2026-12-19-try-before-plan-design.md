# Try before you choose a plan — design

Date: 2026-12-19 · Branch: `feat/try-before-plan` · Status: draft for approval

## Intent

Merchants should see their *own* eyewear on their *own* face before they are
asked for money. Today a fresh install is sent straight to Shopify's Managed
Pricing page and can do nothing until a subscription is approved, so the
moment that sells the app ("that's my frame, on me, in AR") comes after the
paywall, if at all. Paid ads produced installs but no paying shops
(~$175, 2 installs, 0 paying as of 2026-12-16).

The new order:

1. Install app
2. Select a product from their store
3. Generate a free 3D model of it (AI, from the product photos)
4. Try it on in AR, on their phone — *the moment they understand the value*
5. Choose a plan → publish try-on to their store

## Goals

- An unpaid shop can use the admin: Workspace, Models, Tutorial, Help.
- An unpaid shop gets **exactly one free AI model**, ever, per shop domain —
  reinstalling does not grant another.
- An unpaid shop can map that model to one product and preview it on a phone
  through the existing QR / "Open on this computer" preview.
- Going live on the storefront still requires a plan. The last setup step, for
  an unpaid shop, is "Choose a plan to go live".
- Once a plan is active, everything behaves as today; the free model counts
  toward the plan's AI model allowance (Starter 10 means 10 in total).

## Non-goals

- No change to prices, plan names, product limits or the 7-day trial — those
  live in the Partner Dashboard (whether to keep the trial is a separate
  dashboard decision, not code).
- No desktop-webcam try-on inside the admin: Shopify does not delegate camera
  permission to the app iframe. The phone QR stays the AR path.
- No change to owner comps (`FREE_ACCESS_SHOPS` / `FREE_ACCESS_UNTIL`).
- No new separate onboarding page (approach B, rejected below).

## Anti-goals (failure even if it "works")

- **Free storefront try-on.** Any path that lets an unpaid shop's shoppers see
  try-on. In particular `?src=preview` must never bypass billing: it is an
  unsigned query param anyone can add.
- **Unbounded OpenAI spend from unpaid shops.** Install → generate →
  regenerate → uninstall → reinstall must cost at most one generation
  (one photo set: up to 4 runs, 8 OpenAI calls).
- **A paying merchant losing anything** — mappings, models, live try-on —
  because of this change.
- **Reintroducing an App Store review failure** like Ref 127328 (redirect loop /
  blank "200" page for a shop with no plan).

## Constraints

- Billing facts come from `billing.server.js`: `getActivePlanName` (live, admin
  only), `isServable` + `ShopSubscription` row (storefront, no Shopify call),
  fail-closed plan name handling. Keep fail-closed behaviour.
- `api.tryon-config` and `api.tryon-available` are public and edge-cacheable;
  they must not call Shopify.
- The engine is built and committed (`npm run build:engine`); a change to
  `main.js` that is not rebuilt + committed is not deployed.
- `purgeShopData` (shop/redact) deletes `ModelGeneration`, `OpenAiUsage`,
  mappings, assets, sessions, subscriptions. Today the AI allowance is counted
  from `ModelGeneration` rows in `saving`/`saved`, so a purge (48 h after
  uninstall) would reset it. The "free model used" fact must survive the purge.
- React 18 + Polaris `s-*` elements drop `onChange`/arbitrary handlers
  (known trap) — new UI follows existing patterns.
- OpenAI credit was empty 2026-12-09 → topped up by 2026-12-19 (owner
  confirmed), so the flow can ship as soon as it is built and verified; no
  feature switch is needed for rollout.

## Approaches

**A. Open the existing admin; gate only cost and going live. — CHOSEN**
Remove the plan redirect in `app.jsx`; unpaid shops land in the Workspace,
whose setup steps become the five-step flow above. Plan checks move from
"whole admin" to the specific actions that cost money or publish. Reuses
`AddTryOnFlow`, `AiModelFlow`, `PreviewPanel` unchanged in shape.
Trade-off: unpaid merchants can wander into Models/Tutorial/Help; the funnel
is looser than a dedicated page. Chosen because it adds almost no duplicated
UI and paying merchants see the same Workspace they set up in.

**B. Separate onboarding page for unpaid shops, rest of admin still locked.**
Tightest funnel, but copies product-pick / generate / preview into a second
flow to maintain, and merchants switch to a different-looking Workspace after
paying. Rejected.

**Dropped: a $0 "Free preview" plan in Managed Pricing.** Merchants would
still start on the pricing page — the step we want to move to the end.

## Design (decided parts)

### 1. Admin access (`routes/app.jsx`)
- Loader no longer redirects when there is no active plan. It returns
  `activePlan` (or null) and `pricingUrl` for the UI.
- The pricing break-out (`window.open(pricingUrl, "_top")` + plain
  `<a target="_top">` fallback) moves from "on load" to the "Choose a plan"
  action, keeping the existing reasoning about why the fallback is a
  primitive link.

### 2. What an unpaid shop may do

| Action | Unpaid | Paid (unchanged) |
|---|---|---|
| View Workspace / Models / Tutorial / Help | yes | yes |
| Start AI generation | **1 ever** (plus its automatic retries) | plan allowance |
| Save the generated model | yes | yes |
| Map a model to a product | **1 product** | plan product limit |
| Phone / desktop preview of a mapped product | yes (signed link) | yes |
| Upload own GLB | yes; mapping it uses the 1 free product slot *(designer's call)* | yes |
| Storefront try-on (live + photo) | **no** (unchanged gate) | yes |
| Theme embed step / "Turn on try-on" | replaced by "Choose a plan to go live" | yes |

Implementation shape: an explicit "no plan" tier in `billing.server.js`
(e.g. `PREVIEW` / `null` mapped to product limit 1, AI allowance 1) used by
`handleProductAction`, `api.generations`, `api.model-upload`,
`app.models` — instead of each returning 402/"Choose a plan". Unknown plan
names still fail closed to 0; only *no subscription at all* gets the preview
tier.

### 3. The one free model
- For an unpaid shop, the free model is **one photo set**: the first
  generation plus up to `LIMITS.retries` (3) merchant "Try again" runs on that
  same set (`intent: 'retry'`, `retryOf` chain) — **decided by the owner**.
  Each run keeps its one invisible automatic retry, so the ceiling is 4 runs /
  8 OpenAI calls per unpaid shop. Any other generation start (new photos, a
  second product, bulk) is refused with "Choose a plan to create more models".
  The cap counts starts, not saved models (today's count only includes
  `saving`/`saved`, which would let a shop discard and regenerate forever).
- A run that ends `start_failed` (never reached OpenAI, no cost) gives the
  claim back. Runs that fail after reaching OpenAI count as one of the tries;
  if all tries fail, the free model is used *(designer's call)*.
- New table, e.g. `FreeModelClaim { shop @id, claimedAt, generationId }`
  (`generationId` = the root of the retry chain), written in the same
  transaction that starts the first unpaid generation and released if that
  generation ends `start_failed`.
  `purgeShopData` does **not** delete it (documented in `webhooks.server.js`
  as a fraud-prevention record holding only the shop domain and a timestamp).
- Once a plan is active, allowance counting is today's rule (saved models vs
  plan allowance), so the free model, if saved, is one of the plan's models.

### 4. Signed preview links
- `previewUrl()` adds `pt=<token>`; token = base64url of
  `HMAC-SHA256(SHOPIFY_API_SECRET, shop|productId|exp)` plus `exp`. Expiry
  ~24 h; the Workspace regenerates it on every load.
- `api.tryon-config`: if the shop is not servable, accept the request only
  when `pt` verifies for this exact shop + productId and has not expired;
  otherwise 402 as today. Responses served because of a token are
  `Cache-Control: private, no-store` so the edge never caches a paid answer
  under an unpaid shop's key. Token requests never call `recordTryonSeen`.
- Engine `main.js` forwards `pt` from its own URL to the config fetch
  (alongside `src`). Rebuild + commit the engine.
- `api.tryon-available` is unchanged: no token, so an unpaid shop's storefront
  buttons stay hidden even if the merchant switches the embed on.

### 5. Workspace flow (`workspaceState.js`, `SetupSteps`, `app._index.jsx`)
- Setup steps for an unpaid shop: **Pick a product → Create its 3D model
  (free) → Try it on → Choose a plan and go live**. Step 4's action opens
  Managed Pricing top-level. After a plan is active, steps revert to today's
  three (create / review & save / turn on in store), with existing progress
  carried over, so the merchant returns straight to "Turn on try-on".
- Step "Try it on" is done when the merchant has opened the preview at least
  once *(or simply when a mapping exists — builder's call)*; the QR panel is
  shown prominently at that step.
- Free-model messaging: before use, "Your first 3D model is free"; after use,
  generate actions explain "Choose a plan to create more models" with the
  plan link instead of the plan-allowance error.
- `workspaceGuide` gets an unpaid branch whose final action is "Choose a plan
  to go live".

### 6. Lapsed shops
A shop whose plan lapsed now lands in the open admin (previously the pricing
page). It is treated as unpaid: its existing mappings and models stay visible,
storefront follows the existing grace rule, and its free model is considered
used if it ever generated before (any `ModelGeneration` or `FreeModelClaim`).

## Left to the builder

- Exact table/column names, token encoding, expiry value within ~1–24 h.
- Whether "Try it on" completes on mapping or on preview open.
- Test layout (unit tests for billing tier, token sign/verify, allowance
  counting; route tests for tryon-config with/without token; UI tests for the
  unpaid setup steps), following the existing `test/*.test.js` style.
- Copy wording within Shopify's UX tone.

## Verification

- Dev store with no subscription: install → pick product → generate (needs
  OpenAI credit, or a stubbed generation locally) → scan QR → glasses on face →
  storefront product page shows **no** try-on button → choose plan → turn on
  embed → button appears.
- Same shop: second generation attempt is refused with plan messaging;
  uninstall + reinstall (and after a simulated shop/redact purge) still refused.
- Paid shop: no visible change; existing route/billing tests still pass.
- `?src=preview` without a valid `pt` on an unpaid shop still returns 402.
