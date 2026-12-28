/**
 * Public privacy policy. Deliberately outside the `app.` route prefix so it
 * bypasses embedded auth -- the App Store listing needs a URL reachable by
 * anyone, and Shopify's reviewers check that it resolves.
 */
export const meta = () => [{ title: "Privacy Policy — AR Try-on" }];

const UPDATED = "28 December 2026";
const CONTACT = "zendolabs@gmail.com";

export default function Privacy() {
  return (
    <main style={{ maxWidth: "42rem", margin: "0 auto", padding: "2rem 1.5rem", lineHeight: 1.6, fontFamily: "system-ui, sans-serif" }}>
      <h1>Privacy Policy</h1>
      <p><em>Last updated: {UPDATED}</em></p>

      <h2>Camera and face data</h2>
      <p>
        AR Try-on renders eyewear on your face using your device camera. In the
        live try-on, all face tracking runs entirely in your browser, on your
        device. The camera feed is
        never transmitted to our servers, never recorded, and never stored. No
        image, video frame, or biometric template of your face leaves your device
        at any point. (The optional &ldquo;Try on with a photo&rdquo; feature,
        described below, works differently: you choose to upload a photo.)
      </p>
      <p>
        When you close the try-on view, the camera stops and nothing about your
        face persists anywhere.
      </p>

      <h2>What we store</h2>
      <p>We store:</p>
      <ul>
        <li>The store&rsquo;s myshopify domain.</li>
        <li>
          Authentication credentials and the name and email of the staff member
          who installed the app, supplied by Shopify during installation.
        </li>
        <li>3D eyewear models uploaded by the merchant, and their fit measurements.</li>
        <li>Which model is shown on which product.</li>
        <li>
          Daily counts of how many times each store&rsquo;s try-on page was opened,
          grouped by where the visit came from (for example an AI assistant or
          the store&rsquo;s own product page). These counts contain no
          information about any individual shopper. The source of a visit is
          worked out when the page loads, and we do not keep the referring
          address.
        </li>
        <li>
          Daily counts of how many times try-on failed in each store, grouped by
          the kind of problem (for example the camera was blocked or a download
          failed). These counts contain no information about any individual
          shopper or their device.
        </li>
        <li>
          The public listing details of try-on products (name, image, price,
          availability, store name and links) for stores that are listed in AI
          shopping search, so AI shopping agents can find frames to try on.
          Merchants can turn this off in the app.
        </li>
      </ul>
      <p>
        Apart from these anonymous daily counts, and the try-on analytics and
        photo try-on data described below for stores that use those features,
        we store no data about shoppers. We do not build profiles of shoppers
        or follow them from one store to another.
      </p>

      <h2>Try-on analytics</h2>
      <p>
        A store can switch on try-on analytics to see how many visitors use
        try-on and how many of them go on to buy. It is off unless the store
        switches it on, and it only counts visitors whose choice in the
        store&rsquo;s cookie settings allows analytics. For those visitors we
        store, per day:
      </p>
      <ul>
        <li>
          A one-way code made from the browser identifier Shopify gives the
          visitor in that store. We do not store the identifier itself, and the
          code is different in every store.
        </li>
        <li>
          The times at which the visitor saw a product with try-on, opened
          try-on, added a product with try-on to the cart, and bought one.
        </li>
      </ul>
      <p>
        We also count, per day, how many times try-on was opened on each
        product. These counts say nothing about who opened it.
      </p>
      <p>
        We do not store names, email addresses, IP addresses, order numbers or
        amounts, and a visitor&rsquo;s record does not say which products were
        involved. The store sees totals only, never individual visitors. The
        records are deleted after 90 days. We use them for nothing else.
      </p>
      <p>
        With analytics on, the app also tells Shopify, for the store&rsquo;s own
        Shopify Analytics, that a try-on was opened or was followed by an add
        to cart or a purchase, and for which product, without anything that
        identifies the visitor. Separately, a store can choose to have
        &ldquo;try-on opened&rdquo; sent to its own Google Analytics, again only
        for visitors who allow analytics. That data goes straight from the
        browser to the store&rsquo;s Google account, and Google handles it under
        its own privacy policy.
      </p>

      <h2>Shopper try-on links</h2>
      <p>
        Each try-on product has a public try-on page on
        ar-sunglasses-tryon.vercel.app that anyone with the link can open. The
        camera and face rules above apply there too: face tracking stays on the
        shopper&rsquo;s device.
      </p>

      <h2>Try on with a photo</h2>
      <p>
        Some stores enable &ldquo;Try on with a photo&rdquo;, where a shopper
        uploads a photo of themselves to see a product on their face. The
        uploaded photo and the store&rsquo;s product photo are sent to OpenAI,
        which creates the edited picture; OpenAI handles them under its own
        privacy policy. We do not store the uploaded photo or the result: they
        exist only in memory while the request is processed. To enforce daily
        limits we keep a salted one-way hash of the shopper&rsquo;s IP address
        (not the address itself), the store, and a timestamp. These records are
        deleted after about two days, the next time the feature is used. This feature is off unless the store has it enabled.
      </p>

      <h2>AI assistants (MCP)</h2>
      <p>
        A merchant can connect an AI assistant, such as Claude or ChatGPT, to
        manage the app through its MCP server. Connecting is optional. When a
        merchant connects one, we store:
      </p>
      <ul>
        <li>The name the assistant registered with and the addresses it asked to be sent back to after sign-in.</li>
        <li>The store it was connected to and the Shopify staff account ID of the person who signed in. Shopify shows us that person&rsquo;s name during sign-in; we display it on the consent page and do not store it.</li>
        <li>When it was connected and last used, and one-way fingerprints (hashes) of its access tokens. We never store the tokens themselves.</li>
      </ul>
      <p>
        What the assistant asks for, and what the app sends back (for example the
        store&rsquo;s try-on products, models and plan usage), goes to the
        assistant&rsquo;s provider, which handles it under its own privacy
        policy. The assistant gets no access to orders, customers or billing.
        Access tokens expire after an hour and are renewed for up to 30 days. A
        merchant can disconnect an assistant at any time from the app&rsquo;s
        Help page; uninstalling the app disconnects every assistant, and the
        data-erasure request described below deletes these records.
      </p>

      <h2>Retention and deletion</h2>
      <p>
        Uninstalling the app immediately revokes our access to the store.
        Shopify then sends us a data-erasure request approximately 48 hours
        later, at which point all remaining store data is permanently deleted.
        This includes uploaded models and their stored files.
      </p>

      <h2>Service providers</h2>
      <p>
        We use Vercel (application hosting), Neon (database), and Amazon Web
        Services S3 (storage of merchant-uploaded models and photos). Merchant
        data as described above is processed by these providers on our behalf.
        If a merchant uses &ldquo;Create with AI&rdquo;, the frame photos they
        upload or pick from a product are sent to OpenAI, which builds the 3D
        model; those photos are
        deleted from our storage after 30 days. The live try-on camera feed
        is never sent to any provider. Apart from the anonymous daily
        counts, and the try-on analytics and photo try-on data described above
        for stores that use them, we hold no data about shoppers.
      </p>

      <h2>Your rights</h2>
      <p>
        Under the GDPR and similar laws you may request access to, correction of,
        deletion of, or a portable copy of your personal data. Contact us at{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a> and we will respond within 30
        days. Shoppers who submit a request through Shopify should note that,
        apart from the anonymous daily counts, we hold nothing about
        shoppers except, for stores that use photo try-on, the short-lived
        hashed address records described above, which we use only to enforce
        daily limits, and, for stores that use try-on analytics, the visitor
        records described above, which we cannot link to a name or an email
        address. You can ask us to delete them.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about this policy: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
      </p>
    </main>
  );
}
