# Merchant MCP server (design, 2026-12-22)

Status: DRAFT, waiting for the owner's approval. Nothing is built yet.

## Goal

A merchant who uses an AI assistant (Claude, ChatGPT, Cursor, any MCP client) can
connect it to AR Try-on and, without opening the Shopify admin:

- see which products have try-on, which models need attention, and what their
  plan and AI-model allowance has left;
- map a model to a product, change it, or take try-on off a product;
- start "Create with AI" from a product's photos and save the result.

This is step 2 of the agent plan (step 1, discovery, waits for this: an MCP
directory listing needs a server to point at).

## Non-goals (v1)

- Shopper-facing tools (step 3) and an A2A endpoint (step 4).
- Uploading GLB files through the assistant (binary upload over MCP is awkward;
  the admin keeps that).
- Billing actions. Choosing or changing a plan stays in the admin, where Shopify
  shows the charge. Tools return the pricing link instead.
- Sidekick app extensions. Same tools, different surface; a later step.

## Where it lives

Inside the existing Shopify app (`apps/shopify-app`), served by the same Vercel
project in `fra1`, so Admin API calls keep passing the IP allowlist
(ASN 16509, Germany).

- `POST /mcp` (and `GET`/`DELETE` answering 405): MCP Streamable HTTP, **stateless**
  (`sessionIdGenerator: undefined`), one `McpServer` per request, built with
  `@modelcontextprotocol/sdk` 1.32.x and its web-standard (Request/Response)
  transport, inside a React Router resource route.
- Every tool reuses the existing server modules (`models.server`,
  `productActions.server`, `generations.server`, `billing.server`,
  `workspace.server`) so the rules are the admin's rules, not a copy.

## Sign-in (OAuth 2.1, as the MCP authorization spec requires)

The app becomes its own small authorization server for MCP clients. The
merchant proves who they are with **Shopify's own sign-in**, so no new password
or API key exists.

Discovery:

- `/.well-known/oauth-protected-resource` (RFC 9728): resource `…/mcp`,
  authorization server = the app origin.
- `/.well-known/oauth-authorization-server` (RFC 8414): endpoints below,
  `code_challenge_methods_supported: ["S256"]`, public clients only
  (`token_endpoint_auth_methods_supported: ["none"]`).
- `401` from `/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…"`.

Flow:

1. **Client registration**: `POST /oauth/register` (Dynamic Client
   Registration, RFC 7591), which Claude and ChatGPT use. Stores client name +
   redirect URIs. Rate-limited per IP. (Client ID Metadata Documents can be added
   later.)
2. **Authorize**: `GET /oauth/authorize` (PKCE S256 required, `resource` must be
   our `/mcp`). The page asks for the store's `myshopify.com` domain, then sends
   the merchant to Shopify's OAuth for that store with **online (per-user)
   access** and the app's existing scopes.
3. **Shopify callback**: `/oauth/shopify-callback` (new redirect URL, added to
   `shopify.app.toml [auth] redirect_urls`, so it needs `shopify app deploy`).
   The code exchange proves the person is signed in as staff on that store and
   that the store has the app installed (an offline session exists). Refused
   otherwise.
4. **Consent screen**: "Allow <client name> to manage AR Try-on on <store>?",
   listing what it can do and that AI models count against the plan. Allow
   issues our authorization code.
5. **Token**: `POST /oauth/token`: code + PKCE verifier → access token (1 hour)
   + refresh token (30 days, rotated on use). Only SHA-256 hashes are stored.

The access token is bound to (shop, client, Shopify user id). Tool calls use
the shop's existing **offline** session (`unauthenticated.admin(shop)`), so they
act as the app, exactly like the admin's server code does.

Revocation:

- uninstall (`app/uninstalled`) and `shop/redact` delete the shop's MCP grants;
- a "Connected assistants" list with Disconnect, on the app's Additional page
  (small, read from the grants table).

New tables (one migration on the shared Neon database):

- `McpClient` (id, name, redirectUris, createdAt)
- `McpAuthCode` (codeHash, clientId, shop, userId, codeChallenge, redirectUri,
  resource, expiresAt, usedAt)
- `McpGrant` (id, clientId, shop, userId, accessHash, accessExpiresAt,
  refreshHash, refreshExpiresAt, createdAt, lastUsedAt, revokedAt)

## Tools (v1)

Read-only (`readOnlyHint: true`):

| Tool | Returns |
| --- | --- |
| `get_store_status` | plan, products used / plan limit, AI models used / allowance, today's and this week's AI starts left, whether the store is live for shoppers, setup steps still open |
| `list_tryon_products` | mapped products: title, handle, model, variant scope, status (live / not on theme / needs fit review), size multiplier |
| `list_models` | the store's 3D models: label, source (upload / AI), confidence, needs fit review, products using it |
| `find_products` | search the store's products by title (Admin API), each with whether it has try-on, so the assistant can pick ids |
| `get_preview_link` | the signed 24-hour preview link for one product (the same one the admin gives) |
| `list_ai_generations` | recent Create-with-AI jobs and their state |

Writes (each with `destructiveHint` set honestly, so clients ask first):

| Tool | Does | Guard |
| --- | --- | --- |
| `map_model_to_product` | add or change try-on on a product, optional variant scope | plan product limit, same code path as the admin |
| `remove_tryon_from_product` | take try-on off a product (destructive) | — |
| `set_model_size` | change a model's size on faces (0.5–2.5, steps of 0.05; same range as the Models page slider) | — |
| `start_ai_model` | Create with AI from a product's own photos | AI allowance, 10 running, 200/day, 600/week, Preview free-model rule; returns a generation id |
| `save_ai_model` | save a finished generation and optionally put it on its product | same as admin |
| `discard_ai_model` | discard a generation (destructive) | — |

Errors come back as tool errors with the admin's own plain messages (the
`MESSAGES` table in `api.generations`), plus the pricing link when a plan is
the blocker.

## Limits and safety

- **Access needs an active plan** (owner decision 2026-12-22,
  `mcpPlanActive` in `mcpPlan.server.js`): a comped store, or a subscription
  that is ACTIVE now. The storefront's 7-day grace after a lapse does not
  count, nor does a half-price month that has ended. The cached
  `ShopSubscription` row answers; when it says no, Shopify is asked live
  before refusing, so a missed webhook never locks out a paying store.
  - Checked at sign-in, after Shopify confirms the person is staff of the
    store: no plan shows a "Choose a plan" page with the pricing link and
    issues no code.
  - Checked on every `/mcp` request: without a plan the connection stays,
    `get_store_status` still answers, and every other tool returns
    `{ code: "NO_PLAN", pricingUrl }`. Choosing a plan makes it work again
    with no new sign-in.
  - The Help page's AI assistants section shows the same notice and link.
- Inside a plan, the admin's own limits apply (product limit, AI allowance).
- AI starts go through `createGeneration`, so the existing per-shop daily,
  weekly and concurrency limits and the lifetime allowance all apply. No new
  spending path exists.
- Per-grant rate limit on `/mcp` (e.g. 60 calls a minute), on top.
- Tool output never includes tokens, storage keys or other shops' data; every
  query is scoped by the grant's shop.
- Tool descriptions are written for the model: short, factual, say what costs
  allowance.

## Testing

- Unit (vitest, like the rest of `test/`): token issue/verify/rotate/revoke,
  PKCE, redirect URI matching, resource binding, each tool against a fake
  prisma/admin (the repo already fakes both).
- Route tests for `/mcp` 401 + metadata headers, and a full in-process MCP
  client round trip (`tools/list`, a read tool, a refused write).
- End to end on the dev store with the MCP Inspector and Claude, before prod.

## Rollout

1. Ship behind `MCP_ENABLED_SHOPS` (dev store + Gripz), like earlier features.
   Done 2026-12-22 (PR #63); the owner's Claude sign-in worked.
2. Owner tests with Claude on the dev store. Done 2026-12-22.
3. Limit access to active plans, then set `MCP_ENABLED_SHOPS=*` so every store
   with a plan can connect. The variable stays as a kill switch: a list
   narrows it to those stores, and unset means nobody.
4. Mention it in the plan features on the listing, then do step 1's listing
   work (MCP directories, llms.txt "For AI agents" section).

## Owner decisions needed

1. OK to add the new OAuth redirect URL and deploy the app config
   (`shopify app deploy --allow-updates`)?
2. OK to add three tables to the shared Neon database (additive migration)?
3. Writes in v1, or read-only first and writes in a second release?
