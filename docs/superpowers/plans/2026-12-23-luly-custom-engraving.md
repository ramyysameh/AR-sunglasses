# Luly Custom Engraving Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "See your design" button on Luly's custom products that turns a shopper's photo/text into engraving vectors, previews them on a model and in close-up (both faces), adds the design to the cart, and gives the workshop real-size SVG/PDF files.

**Architecture:** Server-side pipeline in the existing Shopify app (`apps/shopify-app`): photo → OpenAI line art → 1-bit → potrace paths; text → HarfBuzz-shaped glyph paths (straight lines or along the rim arc); paths placed into a per-product piece template → real-size SVG (+ guide layer) → PDF. Previews are rasterised from that same SVG with sharp and composited onto merchant-uploaded photos. Designs live in Postgres + S3; the cart line item carries the design link, so no order scopes are needed.

**Tech Stack:** React Router 7 app on Vercel (fra1), Prisma/Neon, S3 (`storage.server.js`), OpenAI `images.edit` (`PHOTO_TRYON_MODEL`), new deps `sharp`, `potrace`, `harfbuzzjs`, `pdf-lib`; vitest; theme app extension (Liquid); static iframe page under `public/`.

**Spec:** `docs/superpowers/specs/2026-12-23-luly-custom-engraving-design.md`

## Global Constraints

- Allowlist in two places, kept in step: env `ENGRAVE_SHOPS` (server lock, comma list, default empty) and `engrave_shops` in `extensions/tryon-button/snippets/tryon_core.liquid` (hides the button). Requires an active plan (`isServable`/`hasFreeAccess`, as `api.photo-tryon.jsx` does).
- No new access scopes. `shopify.app.toml` `[access_scopes]` stays `write_products,write_metaobjects,write_metaobject_definitions`.
- Per product: off until setup is complete (template + model photo + ellipse + close-up photo + close-up mark).
- Limits (env, defaults): `ENGRAVE_PER_CLIENT_DAILY=10`, `ENGRAVE_PER_SHOP_DAILY=300` AI renders; text-only previews count against `ENGRAVE_TEXT_PER_CLIENT_DAILY=100`.
- Retention: `preview` designs deleted after 30 days; `in_cart` after 180 days; `keep=true` never; `done` follows `in_cart` timing. Shop redact deletes all.
- Files: real size in mm; design paths black `#000`; piece outline + hang hole only on layer id `guide` named `GUIDE - do not engrave`, stroke `#FF0000`, hairline = template `hairlineMm`; omitted when `includeOutline` is false; whole drawing mirrored horizontally when `mirror` is true (files only, never previews).
- Line item properties exactly: `Design` = design code, `Design files` = `https://ar-sunglasses-tryon.vercel.app/d/<token>`, `_design_id` = design id.
- Design code format `LU-` + 5 chars from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`; token = 32 hex chars (128-bit, `crypto.randomBytes(16)`).
- Default fonts bundled (OFL, embeddable): Aref Ruqaa (`ruqaa`), Amiri (`naskh`), Reem Kufi (`kufi`), and a Latin display face Oswald (`latin`). **Deviation from spec §10:** shop-uploaded fonts and border SVGs are deferred to a follow-up; this plan ships the four bundled fonts and built-in `none|ring|double` borders.
- Rim text only on `shape: 'circle'` templates; rim font size fixed per template (`rimFontMm`), minimum legible 2.2 mm; too long → error `RIM_TOO_LONG`, never auto-shrink below the minimum.
- Shopper UI copy in Arabic and English (`lang` from the storefront `request.locale` passed in the iframe URL).
- Admin UI: React 18 + Polaris `s-*` — use `onInput`/`onClick` or `ref`+`addEventListener`, never `onChange` on `s-*` elements (see `useModalEvents` in `app.models.jsx`).
- Shopper photos: max 10 MB (`MAX_PHOTO_BYTES`), JPG/PNG/WebP (`sniffImageType`), EXIF-rotated before use.
- OpenAI usage recorded via `recordOpenAiUsage(db, { shop, feature: 'engrave', model, ref, usage })`.
- All tests: `npx vitest run test/<file>` from `apps/shopify-app`. No network in tests; OpenAI, S3 and Admin API are mocked like `test/apiPhotoTryon.route.test.js`.

## Review Focus

1. **Arabic edge cases** — lam-alef ligature, diacritics (tashkeel), Arabic-Indic and Latin digits in dates (`26/4/2007`, `٢٦/٤`), mixed Arabic+Latin on one line: glyphs must stay joined and in visual RTL order. → tests in Task 2.
2. **Awkward shopper photos** — phone photos rotated by EXIF, 10 MB HEIC-renamed-to-jpg, tiny 200 px images, group photos: rotate correctly, reject non-images with `BAD_PHOTO`, never crash the function. → tests in Task 3 and Task 7.
3. **Rim text longer than the ring** — must return `RIM_TOO_LONG` with the max character estimate, not draw overlapping text. → test in Task 2.
4. **Product without a "Back" option, or shopper on a variant whose Back counterpart is missing/sold out** — back engraving must be refused (`BACK_UNAVAILABLE`), never silently added at the blank price. → test in Task 6.
5. **Stale or guessed download link** — unknown/deleted token gives a plain 404 page with no shop data; deleted designs' S3 objects are gone, not just the DB row. → tests in Task 8.

---

## File map

| File | Responsibility |
|---|---|
| `app/engraveGate.server.js` | allowlist + limits (reserve/release attempt) |
| `app/engraveText.server.js` | HarfBuzz shaping → SVG path data; straight lines + rim arc |
| `app/engraveLineArt.server.js` | photo → OpenAI line art → 1-bit → potrace paths |
| `app/engraveFace.server.js` | template + face content → face SVG (mm), mirrored/guide variants |
| `app/engraveFiles.server.js` | face SVG → PDF; two-face PDF |
| `app/engravePreview.server.js` | face SVG → engraved-look PNG; close-up and on-model composites |
| `app/engraveVariant.server.js` | pick the cart variant for back blank/engraved |
| `app/engraveStore.server.js` | design rows + S3 objects, tokens/codes, retention cleanup |
| `app/engraveTemplates.server.js` | template CRUD, setup completeness, admin panel data |
| `app/routes/api.engrave.jsx` | storefront API: preview + mark in cart |
| `app/routes/d.$token.jsx`, `app/routes/d.$token.$file.jsx` | workshop download page + file redirects |
| `app/routes/api.cron.engrave-cleanup.jsx` | daily retention cron |
| `app/routes/app.engraving.$productId.jsx` | admin: product setup (template, photos, marks) |
| `app/routes/app.designs.jsx` | admin: Custom designs list |
| `app/components/EngravingCard.jsx` | Workspace card |
| `public/engrave/index.html` | shopper designer iframe page |
| `app/engrave-fonts/*.ttf` | bundled OFL fonts, server-only |
| `public/engrave/engrave-cart.js` | cart-add helper loaded by the theme snippet (storefront origin) |
| `extensions/tryon-button/snippets/tryon_core.liquid` | button + `postMessage` → `/cart/add.js` |
| `prisma/schema.prisma`, `prisma/migrations/20261224000000_engraving/` | `EngraveTemplate`, `EngraveDesign`, `EngraveAttempt` |

---

### Task 1: Data model, allowlist and limits

**Files:**
- Modify: `prisma/schema.prisma`; Create: `prisma/migrations/20261224000000_engraving/migration.sql`
- Create: `app/engraveGate.server.js`
- Test: `test/engraveGate.server.test.js`

**Interfaces:**
- Produces:
  - Prisma models:
    - `EngraveTemplate { id uuid, shop, productId, shape String /* circle|bar|plate */, outerWmm Float, outerHmm Float, areaWmm Float, areaHmm Float, holeDmm Float?, holeOffsetMm Float? /* from top edge to hole centre */, border String @default("none") /* none|ring|double */, includeOutline Boolean @default(true), mirror Boolean @default(false), hairlineMm Float @default(0.1), rimFontMm Float @default(2.6), backOptionName String? /* e.g. "Back" */, backEngravedValue String?, backBlankValue String?, modelPhotoRef String?, modelEllipse Json? /* {cx,cy,rx,ry,rot} in source px */, closeupPhotoRef String?, closeupMark Json? /* same shape, outer edge of the piece */, enabled Boolean @default(false), updatedAt DateTime @updatedAt; @@unique([shop, productId]) }`
    - `EngraveDesign { id uuid, shop, productId, variantId String?, token String @unique, code String @unique, front Json, back Json, status String @default("preview") /* preview|in_cart|done */, keep Boolean @default(false), createdAt DateTime @default(now()), inCartAt DateTime?; @@index([shop, status, createdAt]) }`
    - `EngraveAttempt { id uuid, shop, clientKey, kind String /* ai|text */, createdAt DateTime @default(now()); @@index([shop, createdAt]); @@index([clientKey, kind, createdAt]) }`
  - `engraveEnabled(shop: string, shops = ENGRAVE_SHOP_LIST): boolean` (reuse `parseShopList` from `photoTryon.server.js`)
  - `ENGRAVE_LIMITS: { perClient: number, perShop: number, textPerClient: number }`
  - `reserveEngraveAttempt(db, { shop, clientKey, kind: 'ai'|'text', count = 1, now = new Date() }): Promise<string[]>` — throws `{ code: 'LIMIT_CLIENT' }` / `{ code: 'LIMIT_SHOP' }`
  - `releaseEngraveAttempts(db, ids: string[]): Promise<void>`

- [ ] **Step 1: Write failing tests** (use `test/helpers/fakePrisma.js`)
  - `engraveEnabled('luly.myshopify.com', ['luly.myshopify.com'])` → `true`; any other shop → `false`; empty list → `false` for every shop.
  - With `perClient: 10`, 10 `ai` reservations for one clientKey succeed, the 11th throws `code: 'LIMIT_CLIENT'`; reservations older than 24 h don't count.
  - `count: 2` when 9 are used throws `LIMIT_CLIENT` and creates no rows.
  - 300 `ai` rows for the shop → next throws `LIMIT_SHOP`.
  - `text` reservations don't count against the `ai` limit and vice versa.
  - `releaseEngraveAttempts(db, ids)` removes exactly those rows.
- [ ] **Step 2:** Run `npx vitest run test/engraveGate.server.test.js` → FAIL (module missing).
- [ ] **Step 3:** Add the models + migration SQL (write it by hand to match `prisma migrate diff` output style of `20261111000000_photo_tryon`), implement `engraveGate.server.js` mirroring `reserveAttempt` in `photoTryon.server.js`.
- [ ] **Step 4:** `npx prisma validate` → valid; tests PASS.
- [ ] **Step 5:** Commit `feat(engrave): data model, allowlist and limits`.

### Task 2: Text to vector (lines and rim)

**Files:**
- Create: `app/engraveText.server.js`, `app/engrave-fonts/{ArefRuqaa-Regular,Amiri-Regular,ReemKufi-Regular,Oswald-Regular}.ttf` + `app/engrave-fonts/OFL.txt`
- Modify: `package.json` (add `harfbuzzjs`); `vercel.json` / function config so the fonts are bundled (`includeFiles` for the route functions that import this module)
- Test: `test/engraveText.server.test.js`

**Interfaces:**
- Produces:
  - `FONT_STYLES = { ruqaa, naskh, kufi, latin }` (keys only exported as an array `FONT_STYLE_KEYS`)
  - `shapeLine(text: string, style: string, sizeMm: number): Promise<{ d: string, widthMm: number, heightMm: number, glyphCount: number }>` — path in mm, origin at the line's left baseline, y down.
  - `layoutTextBlock({ lines: string[], style, areaWmm, areaHmm, maxSizeMm = 12, minSizeMm = 2.2 }): Promise<{ d: string, sizeMm: number }>` — centred in the area, largest size that fits; throws `{ code: 'TEXT_TOO_LONG' }` if it doesn't fit at `minSizeMm`.
  - `layoutRimText({ text, style, radiusMm, sizeMm }): Promise<{ d: string }>` — glyphs placed along a circle of `radiusMm` (baseline), centred on the top, reading right-to-left for RTL text (left-to-right for pure Latin); throws `{ code: 'RIM_TOO_LONG', maxChars: number }` if the run exceeds 330° of arc.
  - `splitTwoLines(text: string): string[]` — break at the space nearest the middle; a single word stays one line.

- [ ] **Step 1: Write failing tests**
  - `shapeLine('لا', 'naskh', 10)` returns `glyphCount === 1` (lam-alef ligature).
  - `shapeLine('أحمد', 'ruqaa', 10)` → `glyphCount <= 4` and `d` non-empty; the x-position of the first glyph drawn for `أ` is greater than that of `د` (RTL visual order: check by shaping `'أ'` and `'د'` separately and comparing the bounding boxes inside the combined run).
  - `shapeLine('مُحَمَّد', 'naskh', 10)` and `shapeLine('محمد', 'naskh', 10)` have the same `widthMm` ±5% (marks don't add advance).
  - `shapeLine('26/4/2007', 'naskh', 5)` and `shapeLine('٢٦/٤/٢٠٠٧', 'naskh', 5)` both produce non-empty paths; mixed `'Eng. نادر'` produces one run with `glyphCount === 9 - 1` (space counted, no `.notdef`: assert no glyph id 0).
  - `layoutTextBlock({ lines:['أحمد'], style:'ruqaa', areaWmm:26, areaHmm:26 })` → `sizeMm <= 12` and the path's bbox fits inside 26×26.
  - 40-word phrase in a 10×4 mm area throws `TEXT_TOO_LONG`.
  - `layoutRimText({ text:'ومن يتوكل على الله فهو حسبه', style:'naskh', radiusMm:13, sizeMm:2.6 })` succeeds; the same text ×4 throws `RIM_TOO_LONG` with `maxChars > 0`.
  - `splitTwoLines('سوف يأتي اليوم')` → 2 lines; `splitTwoLines('Karma')` → `['Karma']`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with `harfbuzzjs` (`hb.createBlob` → face → font, `buffer.guessSegmentProperties()`, `hb.shape`, `font.glyphToPath(gid)` scaled by `sizeMm / unitsPerEm`). Rim: walk shaped glyph advances along the arc, rotating each glyph about its own centre to the tangent.
- [ ] **Step 4:** Tests PASS.
- [ ] **Step 5:** Commit `feat(engrave): shaped Arabic/Latin text to vector paths, rim text`.

### Task 3: Photo to line art to traced paths

**Files:**
- Create: `app/engraveLineArt.server.js`
- Modify: `package.json` (add `sharp`, `potrace`)
- Test: `test/engraveLineArt.server.test.js`, fixtures `test/fixtures/engrave/{portrait-exif6.jpg,lineart-grey.png,tiny.png}`

**Interfaces:**
- Consumes: `getClient` / `PHOTO_MODEL` pattern from `photoTryon.server.js` (export `getClient` there if not exported; do not change its behaviour), `sniffImageType`.
- Produces:
  - `normalisePhoto(bytes: Buffer): Promise<{ bytes: Buffer /* PNG, EXIF-rotated, longest side <= 1536 */, width, height }>` — throws `{ code: 'BAD_PHOTO' }` for non-images or shortest side < 256 px.
  - `LINE_ART_PROMPTS: { person: string, logo: string }`
  - `renderLineArt({ photo: Buffer, kind: 'person'|'logo', onUsage }): Promise<Buffer /* PNG */>` — one `images.edit` call, `size: '1024x1024'`, background white.
  - `toBitmap(png: Buffer, { threshold = 160 } = {}): Promise<Buffer /* 1-bit PNG, trimmed, square-padded */>`
  - `traceToPaths(bitmap: Buffer): Promise<{ d: string, viewBox: [0,0,w,h] }>` — potrace, `turdSize: 4`, `optTolerance: 0.3`, black fill only.

- [ ] **Step 1: Write failing tests**
  - `normalisePhoto(portrait-exif6.jpg)` returns `width < height` (EXIF orientation 6 applied to a landscape-stored file).
  - `normalisePhoto(Buffer.from('not an image'))` and `normalisePhoto(tiny.png /* 120×120 */)` throw `BAD_PHOTO`.
  - `toBitmap(lineart-grey.png)` output has only pixel values 0 and 255.
  - `traceToPaths(await toBitmap(lineart-grey.png))` → `d` starts with `M`, contains no `NaN`, `viewBox[2] === viewBox[3]`.
  - `renderLineArt` with a mocked client: called once with `model: PHOTO_MODEL` and the `person` prompt when `kind:'person'`, `logo` prompt when `kind:'logo'`; `onUsage` called with the response usage.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Prompt wording is the builder's call, constrained by the spec: black line art on pure white, engraving style like hand-drawn portrait line art, hatching instead of grey, keep the person's likeness, drop the background; logo prompt keeps geometry and lettering exactly, flat black.
- [ ] **Step 4:** Tests PASS.
- [ ] **Step 5:** Commit `feat(engrave): photo to line art to traced vector`.

### Task 4: Face SVG and production files

**Files:**
- Create: `app/engraveFace.server.js`, `app/engraveFiles.server.js`
- Modify: `package.json` (add `pdf-lib`)
- Test: `test/engraveFace.server.test.js`, `test/engraveFiles.server.test.js`

**Interfaces:**
- Consumes: Task 2 `layoutTextBlock`, `layoutRimText`, `splitTwoLines`; Task 3 `traceToPaths` output `{ d, viewBox }`.
- Produces:
  - Face content type `Face = { kind: 'blank' } | { kind: 'text', text: string, style: string, dateLine?: string } | { kind: 'photo', photoKind: 'person'|'logo', rimText?: string, rimStyle?: string }`
  - `buildFaceArt({ template, face, traced? }): Promise<{ designD: string }>` — all design paths in mm, template coordinates (origin top-left of the piece outline). Photo: traced art fitted into the engraving area (into the inner circle of radius `areaWmm/2 - rimFontMm*1.6` when `rimText` is set; rim baseline radius `areaWmm/2 - rimFontMm*0.9`). Text: `dateLine` is a second, smaller line (60% size). Blank: empty `designD`.
  - `faceSvg({ template, designD, mode: 'file'|'preview' }): string` — `viewBox="0 0 outerWmm outerHmm"`, `width="<outerWmm>mm" height="<outerHmm>mm"`; border paths (ring = 0.4 mm stroke at `areaWmm/2 + 0.6`, double = two rings) in the design group; `mode:'file'` adds the `guide` layer (if `includeOutline`) and applies `mirror`; `mode:'preview'` never mirrors and never draws the guide.
  - `svgToPdf(svg: string): Promise<Buffer>` — page size = outer mm (1 mm = 72/25.4 pt), paths drawn with `drawSvgPath`, guide layer as a separate optional content group named `GUIDE - do not engrave`.
  - `twoFacePdf({ frontSvg, backSvg }): Promise<Buffer>` — one page, front left, back right, 10 mm gap, each labelled `FRONT` / `BACK` on the guide layer.

- [ ] **Step 1: Write failing tests**
  - Ø30 circle template, `face: {kind:'text', text:'أحمد', style:'ruqaa'}` → `faceSvg(...,'file')` contains `width="30mm"`, a `<g id="guide"` with `stroke="#FF0000"`, and all design path coordinates within [2, 28].
  - Same with `includeOutline:false` → no `id="guide"`.
  - `mirror:true` → file SVG's design group has `transform="matrix(-1 0 0 1 30 0)"`; preview SVG has no transform and no guide.
  - Photo face with `rimText` on a `bar` template throws `{ code: 'RIM_NOT_SUPPORTED' }`.
  - `svgToPdf` on the Ø30 file SVG → PDF whose first page `getSize()` is `85.04 × 85.04` pt (±0.1), and the PDF text contains `GUIDE - do not engrave`.
  - `twoFacePdf` page width = `30 + 10 + 30` mm in pt (±0.1).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests PASS.
- [ ] **Step 5:** Commit `feat(engrave): face SVG and real-size PDF production files`.

### Task 5: Previews (close-up and on model)

**Files:**
- Create: `app/engravePreview.server.js`
- Test: `test/engravePreview.server.test.js`, fixtures `test/fixtures/engrave/{blank-closeup.jpg,model.jpg}`

**Interfaces:**
- Consumes: Task 4 `faceSvg({..., mode:'preview'})`.
- Produces:
  - `engraveTexture(previewSvg: string, sizePx: number): Promise<Buffer /* RGBA PNG: dark lines #2b2b2b at 85% alpha, 1px light emboss offset */>`
  - `renderCloseUp({ photo: Buffer, mark: Ellipse, svg: string }): Promise<Buffer /* JPEG q85, max 1200px */>` — texture scaled so the piece outline matches the mark's outer ellipse.
  - `renderOnModel({ photo: Buffer, ellipse: Ellipse, svg: string }): Promise<Buffer /* JPEG q85, max 1400px */>` — texture fitted to the ellipse (`rx`, `ry` scale, `rot` degrees).
  - `type Ellipse = { cx, cy, rx, ry, rot }` in source-image pixels.

- [ ] **Step 1: Write failing tests**
  - `renderCloseUp` output decodes to JPEG with longest side ≤ 1200; the pixel at the ellipse centre differs from the source photo's pixel there (texture applied) when the face has text; outside the ellipse (sample 10 points) pixels equal the source ±2.
  - Blank face → output equals source (mean abs diff < 1).
  - `renderOnModel` with `rot: 30` vs `rot: 0` produces different outputs; pixels outside `max(rx,ry)` from centre unchanged.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with sharp (`sharp(Buffer.from(svg)).resize()`, `.rotate(rot, {background:transparent})`, `composite`). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(engrave): close-up and on-model previews from the face vector`.

### Task 6: Variant pick and design storage

**Files:**
- Create: `app/engraveVariant.server.js`, `app/engraveStore.server.js`
- Test: `test/engraveVariant.server.test.js`, `test/engraveStore.server.test.js`

**Interfaces:**
- Produces:
  - `pickVariant({ variants: Array<{ id, availableForSale, selectedOptions: {name,value}[] }>, currentVariantId, wantBackEngraved: boolean, template }): string` — returns the variant whose options equal the current one except `template.backOptionName` = `backEngravedValue`/`backBlankValue`. Throws `{ code: 'BACK_UNAVAILABLE' }` if `wantBackEngraved` and there is no `backOptionName`, no matching variant, or it isn't `availableForSale`. If no back option and not engraved → `currentVariantId`.
  - `newDesignIds(): { token: string, code: string }`
  - `saveDesign(db, { shop, productId, front: Face, back: Face, files: { [name: string]: { bytes: Buffer, contentType } } }): Promise<{ id, token, code }>` — S3 keys `engrave/<shop>/<id>/<name>`; names used: `front.orig`, `back.orig`, `front.lineart.png`, `back.lineart.png`, `front.svg`, `back.svg`, `front.pdf`, `back.pdf`, `both.pdf`, `preview-model.jpg`, `preview-front.jpg`, `preview-back.jpg`.
  - `presignDesignFile({ shop, id, name, expiresIn = 300, download = false }): Promise<string>`
  - `getDesignByToken(db, token): Promise<EngraveDesign | null>`
  - `markInCart(db, { shop, id, token, variantId, now }): Promise<boolean>` — only when `token` matches the row (the page holds it); sets `status:'in_cart'`, `inCartAt`.
  - `setDesignFlags(db, { shop, id, status?, keep? })`
  - `listDesigns(db, { shop, status = ['in_cart','done'], q?, cursor?, take = 50 })`
  - `cleanupDesigns(db, { now, deleteObjects }): Promise<{ deleted: number }>` — rules from Global Constraints; deletes S3 prefix `engrave/<shop>/<id>/` then the row.
  - `purgeShopDesigns(db, shop, deleteObjects)` — called from `purgeShopData` in `webhooks.server.js` (guard `shop` non-empty, see the comment there).

- [ ] **Step 1: Write failing tests**
  - Variants `[{Back:Blank,Size:30},{Back:Engraved,Size:30},{Back:Blank,Size:40},{Back:Engraved,Size:40, availableForSale:false}]`: current = Blank/30 + engraved → Engraved/30 id; current = Blank/40 + engraved → throws `BACK_UNAVAILABLE`; template without `backOptionName` + engraved → `BACK_UNAVAILABLE`; not engraved → current id.
  - `newDesignIds()` ×1000: all codes match `/^LU-[2-9A-HJ-NP-Z]{5}$/`, tokens `/^[0-9a-f]{32}$/`, no duplicates.
  - `markInCart` with the wrong token → `false`, status unchanged.
  - `cleanupDesigns` at `now`: preview 31 d old → deleted; preview 29 d → kept; in_cart 181 d → deleted; in_cart 179 d → kept; keep:true 400 d → kept; `deleteObjects` called with the design prefix before the row disappears.
  - `purgeShopData(db, 'a.myshopify.com')` deletes only that shop's designs (other shop's rows remain).
- [ ] **Step 2:** FAIL. **Step 3:** Implement (extend `storage.server.js` with `putObject`, `deletePrefix`, `presignGet` helpers if missing). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(engrave): variant pick, design storage and retention`.

### Task 7: Storefront API

**Files:**
- Create: `app/routes/api.engrave.jsx`
- Test: `test/apiEngrave.route.test.js`

**Interfaces:**
- Consumes: Tasks 1–6; `isServable`, `hasFreeAccess`, `getShopSubscription` (billing), `unauthenticated.admin(shop)`, `clientKeyFor`, `recordOpenAiUsage`, template loader `getTemplate(db, shop, productId)` from Task 9 (define it in `app/engraveTemplates.server.js` here; Task 9 adds the rest).
- Produces: `POST /api/engrave` (`export const config = { maxDuration: 120 }`), CORS like `api.photo-tryon.jsx`.
  - `step=preview` multipart: `shop, productId, variantId, front (JSON Face), back (JSON Face), frontPhoto?, backPhoto?` → `200 { designId, token, code, variantId, previews: { model, front, back } /* presigned GET URLs */ }`. Error codes/status: `NOT_ENABLED 403`, `NOT_SET_UP 404`, `BAD_PHOTO 400`, `PHOTO_REFUSED 422`, `TEXT_TOO_LONG 422`, `RIM_TOO_LONG 422 (+maxChars)`, `RIM_NOT_SUPPORTED 422`, `BACK_UNAVAILABLE 409`, `LIMIT_CLIENT 429`, `LIMIT_SHOP 429`, `AI_FAILED 502`.
  - `step=cart` form: `shop, designId, token, variantId` → `200 { ok: true }` or `404`.
  - `GET /api/engrave?shop&productId` (`loader`) → `200 { shape, hasBackOption, rimText: shape === 'circle', styles: FONT_STYLE_KEYS }`, `404 NOT_SET_UP` when the template is missing or disabled, `403 NOT_ENABLED` for other shops.
  - Both photo faces' line art rendered in parallel (`Promise.all`); attempts reserved before AI (`count` = number of photo faces), released on AI failure.
  - Product variants fetched via Admin GraphQL `product(id){ variants(first:100){ nodes{ id availableForSale selectedOptions{name value} } } }`.

- [ ] **Step 1: Write failing tests** (mock style of `test/apiPhotoTryon.route.test.js`)
  - Shop not in `ENGRAVE_SHOPS` → 403 `NOT_ENABLED`; not servable → 403; template `enabled:false` → 404 `NOT_SET_UP`.
  - Text-front + blank-back → no OpenAI call, one `text` attempt, response has `code` and 3 preview URLs, `saveDesign` received `front.svg`, `front.pdf`, `both.pdf`.
  - Photo-front + photo-back → `renderLineArt` called twice, one reservation with `count: 2`; when the second render throws, both attempt ids are released and status is 502 `AI_FAILED`.
  - Back engraved on a product without the option → 409 `BACK_UNAVAILABLE` and no AI call (checked before AI).
  - `frontPhoto` of 11 MB → 413 `BAD_PHOTO`.
  - `step=cart` with wrong token → 404; right token → 200 and `markInCart` called with the variantId.
  - `GET` for a circle template → `rimText: true`; bar → `false`; disabled template → 404.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(engrave): storefront preview + cart API`.

### Task 8: Workshop download page and cleanup cron

**Files:**
- Create: `app/routes/d.$token.jsx`, `app/routes/d.$token.$file.jsx`, `app/routes/api.cron.engrave-cleanup.jsx`
- Modify: `vercel.json` (cron `{ "path": "/api/cron/engrave-cleanup", "schedule": "41 2 * * *" }`)
- Test: `test/engraveDownload.route.test.js`, `test/engraveCleanup.route.test.js`

**Interfaces:**
- Consumes: `getDesignByToken`, `presignDesignFile`, `cleanupDesigns`.
- Produces:
  - `GET /d/<token>`: HTML page (`<meta name="robots" content="noindex,nofollow">`, `Cache-Control: private, no-store`) with code, date, product title, the three previews, original uploads, and links to `/d/<token>/<file>` for `front.svg|front.pdf|back.svg|back.pdf|both.pdf`. Back links hidden when the back is blank.
  - `GET /d/<token>/<file>`: 302 to a 5-minute presigned URL with `Content-Disposition: attachment; filename="<code>-<file>"`; unknown file name → 404.
  - Cron: `CRON_SECRET` bearer check copied from `api.cron.catalog-sync.jsx`; returns `{ deleted }`.

- [ ] **Step 1: Write failing tests**
  - Unknown token → 404, body contains no shop domain and no code.
  - Known token → 200, `X-Robots-Tag`/meta noindex present, 5 file links for a two-face design, 3 for a blank back.
  - `/d/<token>/evil.txt` → 404; `/d/<token>/front.pdf` → 302 to the presigned URL; filename starts with the design code.
  - Cron without the bearer → 401; with it → calls `cleanupDesigns` once.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(engrave): workshop download page and retention cron`.

### Task 9: Admin — product setup, Workspace card, Custom designs

**Files:**
- Modify: `app/engraveTemplates.server.js` (from Task 7), `app/routes/app._index.jsx` (loader + card), `app/components/` (new `EngravingCard.jsx`), app nav (`app/routes/app.jsx`) — "Custom designs" link only when `engraveEnabled(shop)`
- Create: `app/routes/app.engraving.$productId.jsx`, `app/routes/app.designs.jsx`, `app/components/EllipseMarker.jsx`
- Test: `test/engraveTemplates.server.test.js`, `test/engravingCard.ui.test.js`, `test/ellipseMarker.ui.test.js`, `test/appDesigns.loader.test.js`

**Interfaces:**
- Produces:
  - `getTemplate(db, shop, productId)`, `saveTemplate(db, { shop, productId, fields })` (validates: sizes > 0, `areaWmm <= outerWmm`, `areaHmm <= outerHmm`, shape in enum; returns `{ errors }` keyed by field), `isSetupComplete(template): boolean`, `setTemplateEnabled({ db, admin, shop, productId, enabled })` (refuses when not complete; writes the app-owned product metafield `$app:tryon.engrave_on` = true/false **before** the DB row, same order as `setProductPhotoTryon`), `uploadTemplatePhoto({ shop, productId, which: 'model'|'closeup', bytes })` → S3 `engrave/<shop>/templates/<productId>/<which>.jpg` (normalised with `normalisePhoto`).
  - `loadEngravingPanel({ db, admin, shop }): Promise<{ products: Array<{ productId, title, image, setup: 'none'|'partial'|'complete', enabled }> }>`
  - `EllipseMarker({ imageUrl, value: Ellipse|null, onInput(Ellipse) })` — drag to move, corner handles for rx/ry, rotate handle; pure SVG overlay, no Polaris events.
  - Setup page sections: Piece (shape, sizes, hole, border, outline/mirror/hairline), Back engraving (option name + the two values, picked from the product's real options), Model photo + ellipse, Close-up photo + mark, Preview button (renders a sample text design through `faceSvg`+`renderCloseUp` server-side so the merchant can check placement), Enable switch.
  - Custom designs page: list from `listDesigns`, search by code, thumbnails, download links (`/d/<token>`), Mark done / Keep / Delete.

- [ ] **Step 1: Write failing tests**
  - `saveTemplate` with `areaWmm: 40, outerWmm: 30` → `errors.areaWmm`; valid → saved.
  - `setTemplateEnabled(..., true)` on a complete template calls `metafieldsSet` with key `engrave_on`, value `"true"`, before updating the row.
  - `isSetupComplete` false until all of: template sizes, `modelPhotoRef`, `modelEllipse`, `closeupPhotoRef`, `closeupMark`; `setTemplateEnabled(..., true)` refuses with `{ code: 'NOT_COMPLETE' }` before that.
  - Card renders "Set up" / "Finish setup" / "On"/"Off" per product state; nothing renders when the shop isn't enabled.
  - `EllipseMarker`: dispatching pointer events on the move handle calls `onInput` with a changed `cx` (use `fireEvent.pointerDown/Move/Up`).
  - Designs loader for a non-enabled shop → redirect to `/app`; enabled → only that shop's `in_cart`/`done` designs.
- [ ] **Step 2:** FAIL. **Step 3:** Implement (Polaris `s-*` events: `onInput`/`onClick` or `ref`+`addEventListener` only). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(engrave): admin product setup, Workspace card, Custom designs`.

### Task 10: Shopper designer page and theme button

**Files:**
- Create: `public/engrave/index.html` (+ `public/engrave/engrave.js`, `public/engrave/engrave.css`, `public/engrave/engrave-cart.js`)
- Modify: `extensions/tryon-button/snippets/tryon_core.liquid`, `extensions/tryon-button/locales/en.default.json` (+ `ar.json`)
- Test: `test/engravePage.ui.test.js` (jsdom, loads `engrave.js`), `test/engraveCart.test.js`

**Interfaces:**
- Consumes: `POST /api/engrave` (Task 7).
- Produces:
  - iframe URL `{{ app_origin }}/engrave/index.html?shop=…&productId=<gid>&variantId=<gid>&lang=ar|en`.
  - Page → parent message `{ type: 'ar-engrave:add', designId, code, token, variantId, filesUrl }`; parent → page `{ type: 'ar-engrave:added', ok, error? }`.
  - Liquid: `engrave_shops` list; "See your design" button only when the shop is listed **and** `product.metafields["$app:tryon"].engrave_on.value == true` (written by Task 9). The snippet loads `{{ app_origin }}/engrave/engrave-cart.js` and calls `window.ArEngrave.listen(appOrigin)`.
  - `engrave-cart.js` exports (UMD on `window.ArEngrave`, plus `module.exports` for tests): `buildCartAdd({ variantId, code, token, designId, appOrigin }) → { items: [{ id: <numeric variant id>, quantity: 1, properties: { Design, 'Design files', _design_id } }] }` and `listen(appOrigin, { fetchImpl = fetch, go = (u) => location.assign(u) })` — ignores messages whose `event.origin !== appOrigin` or `type !== 'ar-engrave:add'`; POSTs `/cart/add.js`, then `step=cart` to the API, then `go('/cart')`; on failure posts `ar-engrave:added {ok:false}` back to the iframe.
  - Page UI per the spec sketch: per face Photo/logo | Name/phrase (| Blank for back), person/logo toggle for photos, style select (`ruqaa|naskh|kufi|latin`), optional date line, optional rim text (round templates only); "Show me" → progress → [On model][Front][Back] switch → "Change design" / "Add to cart — <price>".

- [ ] **Step 1: Write failing tests**
  - Back set to Blank hides back inputs; submitting builds `back: {kind:'blank'}`.
  - Rim text input hidden when the Task 7 `GET` config says `rimText: false`; back "Photo/Name" choices hidden when `hasBackOption: false`.
  - Error `RIM_TOO_LONG` shows the localised message including `maxChars`.
  - "Add to cart" posts exactly one `ar-engrave:add` message with the response's `designId`, `code`, `token`, `variantId`.
  - `buildCartAdd({ variantId:'gid://shopify/ProductVariant/42', code:'LU-7K3Q9', token:'ab…', designId:'d1', appOrigin:'https://ar-sunglasses-tryon.vercel.app' })` → `items[0].id === 42`, properties exactly `Design: 'LU-7K3Q9'`, `'Design files': 'https://ar-sunglasses-tryon.vercel.app/d/ab…'`, `_design_id: 'd1'`.
  - `listen` ignores a message from `https://evil.example` (no fetch); a valid message → `/cart/add.js` then the `step=cart` call then `go('/cart')`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run build` succeeds.
- [ ] **Step 5:** Commit `feat(engrave): shopper designer page and storefront button`.

### Task 11: Tune on real samples and ship

**Files:** `scripts/engrave-sample-run.mjs` (create), `docs/superpowers/specs/2026-12-23-luly-custom-engraving-design.md` (append "Tuning results")

- [ ] **Step 1:** Write `scripts/engrave-sample-run.mjs <dir>`: for every photo in the folder, run `normalisePhoto → renderLineArt → toBitmap → traceToPaths → faceSvg` on a Ø30 template and write `<name>.svg`, `<name>.pdf`, `<name>-closeup.jpg` next to it. Uses `OPENAI_API_KEY` from the environment (owner runs it with the key from `marketing/.env`).
- [ ] **Step 2:** Run on the 5–10 client photos + compare with their designer's line art side by side; adjust prompts/threshold/potrace params until the owner signs off. Record the final values and 3 example comparisons in the spec.
- [ ] **Step 3:** Open the generated PDFs in CorelDRAW (owner) — confirm size, layer, and that the guide layer can be hidden.
- [ ] **Step 4:** Full suite `npx vitest run` PASS; `npm run build` PASS.
- [ ] **Step 5:** PR → merge → Vercel deploy (migration runs) → set `ENGRAVE_SHOPS=<luly myshopify domain>` in Vercel prod → `shopify app deploy --allow-updates` for the theme extension.
- [ ] **Step 6:** End-to-end on the dev store `ar-tryon-dev-xbqbnjhd` (add it to both allowlists): set up one product, design text-front/photo-back, add to cart, place a test order, open the order in Shopify admin and download all five files from the `Design files` link.
