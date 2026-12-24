# Custom engraving preview + production vectors (Luly Accessories) — design

Date: 2026-12-23 · Branch: `docs/luly-engrave-design` · Status: draft for approval

## Intent

Luly Accessories (Instagram `luly_for_accessories`, Egypt) sells laser-engraved
pieces: round medallions and pendants on chains, keychain medals, bar tags and
tasbih (prayer beads) with an engraved plate. Most orders are custom: a loved
one's photo, a car logo, a name, a date or a verse, often one design on each
face. Today a shopper sends the photo by DM, and the shop's designer redraws it
by hand in CorelDRAW as black-and-white line art, sets the name in Arabic
calligraphy, and gangs many customers' pieces onto one sheet for the laser
(five sample sheets were supplied: pure vector, text converted to curves,
real-size mm).

Two problems, one feature:

1. **The shopper can't see the result before buying.** They pay for a
   personal gift on trust.
2. **Every custom order costs designer time** to redraw the photo.

The feature: on a custom product page, the shopper uploads a photo and/or types
a name for each face, sees the piece **worn or held by a model** with that
design engraved (front) and a close-up of the other face (back), and orders it.
**What they approved is exactly what gets engraved**: the shop receives
real-size vector files (SVG + PDF) for each face with the order, ready for
CorelDRAW and the laser.

Commercial context: Luly gets a private AR Try-on plan at 100 USD/year. Like
the LEXI/qirpee "Try on with a photo", this is a per-shop feature switched on
by allowlist, not a feature for every store (it may be generalised later).

## What exists today (reuse)

From the "Try on with a photo" feature (`app/photoTryon.server.js`,
`app/routes/api.photo-tryon.jsx`, `public/photo-tryon/`,
`extensions/tryon-button/snippets/tryon_core.liquid`, `PhotoTryonCard.jsx`):

- Per-shop allowlist in two places that must stay in step: server env
  `PHOTO_TRYON_SHOPS` (the real lock) and the `photo_tryon_shops` list in
  `tryon_core.liquid` (only hides the button).
- A storefront button that opens an iframe page served from the app origin
  (`/photo-tryon/index.html?shop=…&productId=…`).
- Per-shopper and per-shop daily limits (`PhotoTryon` table,
  `PHOTO_TRYON_PER_CLIENT_DAILY` / `PHOTO_TRYON_PER_SHOP_DAILY`).
- A per-product off switch in the Workspace (`PhotoTryonOff` row +
  `$app:tryon.photo_off` metafield).
- OpenAI image edits (`images.edit`, model `PHOTO_TRYON_MODEL`, default
  `gpt-image-2.5-sunburst`) with usage recorded per shop.
- A result page that switches between "versions" (glasses only / with chain).
- S3 storage helpers in `storage.server.js` (bucket `artryon-models-gripz`).

Today's prompts are all about sunglasses; none of them can be reused as is.
Today the photo feature **stores no photos**: this feature is the first that
must keep shopper images (see Retention).

## Goals

- On an enabled product of an enabled shop, a "See your design" button opens a
  designer page.
- For **each face** (front, back) the shopper chooses one of: **photo or logo**,
  **name or phrase**, or **blank** (back only). The back defaults to blank.
  A **photo face may also carry text around the rim** (a name, phrase or verse
  running along the circle around the portrait, as in the client's samples).
  Decided by the owner 2026-12-23: option (b) — one main thing per face, plus
  rim text on photo faces; no free photo-plus-text-lines layout.
- The shopper sees two pictures with a Front / Back switch:
  - **Front:** the product's model photo with the front design engraved on the
    piece.
  - **Back:** a flat close-up of the piece with the back design engraved.
  - **Front close-up:** the same flat close-up for the front face, so the
    shopper can check the portrait and spelling (on the model the piece is too
    small to judge). Result switch: [On model] [Front] [Back].
- Both pictures are rendered **from the production vector**, so the preview
  and the engraved piece match.
- "Add to cart" puts the product in the Shopify cart with the design attached
  and the right price (back engraving costs extra).
- The shop gets, for each ordered design, a real-size **SVG and PDF per face**
  that CorelDRAW opens, plus a combined two-face PDF.
- Merchant setup per product happens in the app admin: piece template (shape +
  size), model photo with the piece marked, flat blank-piece photo.

## Non-goals

- **No ganging** of several orders onto one laser sheet. Later.
- **No orders import** from their DM sheet. Separate project (blocked: the
  sheet supplied is a product catalogue, not orders).
- **No store redesign.** Separate, later project with its own rules.
- No colour printing: engraving is single-colour line art.
- No AR / live camera for these pieces.
- Not offered to other stores in this version.

## Anti-goals (failure even if it "works")

- **Preview ≠ engraving.** Any path where the shopper approves one picture and
  the workshop receives a different drawing.
- **Wrong text.** Arabic letters disconnected, reversed, or wrongly shaped in
  the preview or the file. A misspelled name on a gift is a refund.
- **Leaking customers' family photos.** Designs reachable by guessing a URL,
  kept forever, or exposed to other shops.
- **Unbounded OpenAI spend** from one shopper retrying endlessly.
- **New permissions for every store.** Adding order scopes to the public app
  would prompt every installed merchant and invite App Store review; avoid.
- Breaking LEXI's existing photo try-on.

## Constraints

- **The app has no order access.** Scopes are
  `write_products,write_metaobjects,write_metaobject_definitions` — no
  `read_orders`/`write_orders`, no order webhooks. So the app cannot attach
  files to an order or learn that an order was placed (see Delivery).
- The designer page runs in an iframe on the app origin; the storefront cart
  (`/cart/add.js`) is on the shop's domain, so adding to cart must go through
  the parent page (the theme snippet) via `postMessage`.
- Line item properties cannot change price. Extra charges must be variants.
- Vercel functions (fra1, Admin API IP allowlist is Germany/AWS — see
  memory). OpenAI image edits take ~20–30 s per call.
- Arabic must be shaped correctly (joining, ligatures, right-to-left). Plain
  font-to-path conversion without a shaping engine gets this wrong.
- Fonts embedded as outlines in delivered files must be licensed for that use.
- Production files must be real size in mm, pure vector, text as curves (the
  supplied sheets are exactly that).

## Approaches

**A. Make the vector when the preview is made (CHOSEN by the owner,
2026-12-23).** Photo → AI line art → traced to vector immediately; both preview
pictures are drawn from that vector; the stored design is linked to the cart
item; files are ready the moment an order exists.
Trade-off: every preview's design is stored, bought or not → needs a deletion
rule.

**B. Make the vector at order time.** Preview stores only the line-art image;
tracing happens when the order arrives. Rejected: tracing changes the drawing
slightly, so the engraving can differ from what was approved (breaks the main
anti-goal), and it needs order webhooks the app doesn't have.

**C. Outside vectorising service** (paid per image). Rejected: clean
black-and-white line art traces well with potrace for free, and a third party
would hold customers' family photos.

## Design

### Shopper flow

```
Product page (custom medallion)
  [Try on]? (only if a 3D model is mapped — not for these products)
  [See your design]
     ↓ iframe
  FRONT  ( Photo / logo | Name / phrase )
         photo: [upload]  rim text (optional): [ ومن يتوكل على الله ]
         or   text: [ أحمد        ] [style ▾]
  BACK   ( Blank | Photo / logo | Name / phrase )   "+100 EGP"
  [Show me]
     ↓  text-only: ~1 s · with a photo: ~20–30 s per photo
  ┌─────────────────────┐
  │ model wearing piece │  [Front] [Back]
  │ front engraved      │
  └─────────────────────┘
  [Change design]   [Add to cart — 590 EGP]
```

### 1. Photo → line art (the only AI step)

One `images.edit` call per photo face: input the shopper's photo, output
black-and-white engraving-style line art on a pure white background, cropped to
the subject, high contrast, no grey fills — matching the portrait style in the
supplied sheets (bold solid black hair and dark clothing, white skin, no
hatching, no background). On round pieces the bust fills the disc: the head
stays whole and clear of the rim text, the edge cuts the shoulders. Separate prompt variants for **portrait**, **logo/emblem**
(keep geometry, don't redraw) and **scene/group**; the shopper picks "person"
or "logo" in the form. Then thresholded server-side to pure 1-bit before
tracing.

### 2. Trace to vector

potrace (Node) on the 1-bit image → SVG paths. Fixed parameters tuned on
sample portraits (turdsize to drop specks, smoothing). Paths are scaled into
the face's engraving area.

### 3. Text → vector

Shaping with HarfBuzz (`harfbuzzjs`) + glyph outlines from the font file →
SVG paths. Layout: one or two lines, centred, auto-fitted to the engraving
area (shrink to fit, line break at a space when two lines fit better). A small
set of styles = fonts the shop licenses (e.g. a Diwani/Thuluth-style
calligraphy font + a Latin display font for English names). Latin and Arabic
both supported; mixed scripts per line allowed. Optional second line for a
date.

**Rim text (photo faces only).** The photo's line art is fitted into an inner
circle; the text is shaped the same way (HarfBuzz) and laid along an arc in
the ring between the inner circle and the border, reading right-to-left for
Arabic, centred at the top (or wrapping the full circle if long). Font size is
fixed per template; if the text is longer than the ring the shopper is asked
to shorten it (no silent shrinking below a legible minimum). Templates whose
shape is not round (bars, plates) do not offer rim text.

### 4. Piece templates

Per product (or per product option) the merchant picks a template:

| Field | Example |
|---|---|
| shape | circle / rounded bar / rectangle plate |
| outer size (mm) | Ø 30 |
| engraving area | circle Ø 26, centred |
| hang loop | top, Ø 3 hole (drawn in the file as a cut line, not engraved) |
| border | none / thin ring / ornamental ring (from a small set of vector borders the shop supplies) |

The production file per face = border + design paths at real size, black.
The piece outline and hang hole go on a **separate layer in a different colour
named `GUIDE - do not engrave`**, and each template has an "include outline"
switch (off if the pieces are pre-made blanks), so the guide can never be
lasered onto a piece by accident. Mirroring and hairline width are template
settings too, defaulted from the client's answer.

### 5. Preview rendering (from the vector, no AI)

- **Back (close-up):** the merchant's flat photo of the blank piece; the face
  vector is rendered on top as an engraving (dark lines with a slight
  metallic/emboss shading) inside the engraving area the merchant marked on
  that photo.
- **Front close-up:** same as Back, with the front vector.
- **Front (on the model):** a model photo the merchant **uploads in the app
  admin** (stored in S3, not read from the product's Shopify images, so
  reordering or replacing product images never breaks the marks). Usually the
  same picture as the product's first image (redesign rule #1). The merchant
  marks the piece's face once as an ellipse (centre, two radii, rotation); the
  front vector is rendered into that ellipse with the same engraving look.

Both are composited server-side (sharp) from the SVG, so they are exact. This
means **one AI call per photo face and zero for text**. Realism is limited to
flat, mostly front-facing pieces; if the model photo shows the piece at an
angle, the ellipse handles simple tilt, not curvature.

### 6. Add to cart and price

- The designer page `postMessage`s `{variantId, designId}` to the theme
  snippet, which calls `/cart/add.js` with line item properties:
  - `Design` → a short code, e.g. `LU-7K3Q9` (visible to staff and shopper)
  - `_Design files` → `https://<app>/d/<token>` (staff download page; hidden
    from the shopper, shown on the order in the admin)
  - `_design_id` → internal id (hidden from the shopper)
- The back-engraving charge is a **product option** the shop sets up in
  Shopify (e.g. option "Back" with values "Blank" / "Engraved", the second
  priced +100 EGP). The designer page picks the matching variant from the
  product's variants; prices stay in Shopify. If the product has no such
  option, back engraving is free / unavailable (merchant's choice in
  settings).
- The "custom orders cost +10%" redesign rule is likewise a price set on the
  variant in Shopify, not computed by the app.

### 7. Delivery to the workshop (no order scopes)

- Line item properties appear on the order in Shopify admin, the order
  printout and notification emails, so **the files link is on every order**
  without any new permission.
- `/d/<token>`: a download page (unguessable 128-bit token, no login, served
  `noindex`) showing both faces' previews, the original uploads, and buttons
  for **front.svg, front.pdf, back.svg, back.pdf, both.pdf**. Also shows the
  design code and creation date.
- **Custom designs** page in the app admin (enabled shops only): list of
  designs that were **added to cart**, newest first, with code, product, date,
  thumbnails and download buttons; search by design code. A staff member can
  mark one **done** (or **keep**) — this is how the app knows a design matters,
  since it can't see orders.

### 8. Retention

- Designs never added to cart: deleted after **30 days** (photo, line art,
  vectors, previews).
- Designs added to cart: kept **180 days**, or until a staff member deletes
  them; "keep" pins one indefinitely (repeat customers).
- Original photos are stored privately in S3 under a per-shop prefix; never
  public; downloads go through short-lived presigned URLs from the token page.
- `shop/redact` and `customers/redact`: shop redact deletes all of the shop's
  designs. (Customer redact can't map a customer to designs without order
  access; documented as a known gap, with staff delete as the remedy.)

### 9. Gating, limits, cost

- New allowlist `ENGRAVE_SHOPS` (server) + `engrave_shops` in
  `tryon_core.liquid`, same two-place pattern as photo try-on; requires an
  active plan (Luly's private plan) like everything else.
- Enabled per product: off by default (unlike photo try-on); turned on by
  completing the product's setup (template + photos) in the admin.
- Limits: per shopper 10 AI renders/day, per shop 300/day (env, reusing the
  attempt-table pattern). Text-only previews are not AI and count against a
  separate high limit only to stop abuse.
- OpenAI usage recorded with `feature: 'engrave'`. Owner absorbs the cost
  within the 100 USD/year plan.

### 10. Merchant setup (admin)

A "Custom engraving" card in the Workspace for enabled shops, per product:
template picker, upload/mark model photo (ellipse tool), upload/mark blank
close-up, back-engraving option mapping, on/off. Plus a shop-level fonts &
borders section (upload licensed font files and border SVGs).

## Calls made by Claude (please check)

0. (after the builder check) A **front close-up** is added to the result, the
   **model photo is uploaded in the admin** rather than read from Shopify
   product images, and the **outline goes on a separate guide layer** with an
   off switch.

1. Delivery uses cart **line item properties + token download page**, not
   order access — avoids new scopes on the public app.
2. **Previews are composited from the vector, not drawn by AI** — the only AI
   step is photo → line art. Cheaper, exact; less "photographic" than an
   AI-drawn scene.
3. Retention **30 days unbought / 180 days in cart / keep pins**.
4. Feature is **off by default per product**, turned on by finishing setup.
5. Limits 10/shopper/day, 300/shop/day.
6. Shopper picks "person" vs "logo" so the AI prompt can preserve logos.
7. Extra charges come from Shopify variants; the app never sets prices.

## What the client must provide

- Shopify store domain, app installed, private plan accepted.
- How the products are modelled (OPEN, asked 2026-12-23, not yet answered):
  options on one product vs separate products. **Assumption until answered:
  templates and photos are set per product**, with sizes as separate products;
  if sizes turn out to be variants, templates must be keyed per variant.
- For each custom product: real outer size and engraving area in mm, hole
  position, border style.
- A model photo with the blank piece clearly visible and as frontal as
  possible, and a flat close-up of the blank piece, per product.
- The fonts their designer uses, with a licence that allows embedding as
  outlines (or approve substitutes we pick).
- Border/ornament vectors they want offered.
- Laser setup: are pieces pre-made blanks or cut by the laser; which colours /
  layers mean engrave vs cut; mirrored or not; hairline width.
- 5–10 real customer photos + their designer's finished line art, to tune the
  line-art prompt and compare quality before launch.

## Left to the builder

Module layout, prompt wording and potrace parameters (tuned on the samples),
data model details, PDF generation library, the ellipse-marking UI, the exact
engraving shading, error copy (Arabic + English UI), test strategy.
