/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */

// A native form and checkbox on purpose: React 18 drops onChange/onClick on
// Polaris s-* elements, so no handler may sit on one. The route passes
// onToggle to submit through its fetcher; without it the form posts normally.
export default function AgentListingSwitch({ listed, pending = false, error = null, onToggle }) {
  // null = the saved setting could not be read: show it, but do not guess.
  const unknown = listed === null || listed === undefined
  return (
    <form
      method="post"
      className="agent-listing"
      onSubmit={(event) => {
        if (!onToggle) return
        event.preventDefault()
        onToggle(new FormData(event.currentTarget))
      }}
    >
      <input type="hidden" name="intent" value="set-agent-listing" />
      <input type="hidden" name="listed" value={listed === false ? 'true' : 'false'} />
      <label>
        <input
          type="checkbox"
          checked={listed === true}
          disabled={pending || unknown}
          onChange={(event) => event.currentTarget.form?.requestSubmit()}
        />
        {' '}List my try-on frames in AI shopping search
      </label>
      <s-paragraph>Lets AI shopping assistants find your try-on frames and send shoppers to them.</s-paragraph>
      {/* Promises about agentSearch.server.js and the daily catalog sync: keep them true.
          Don't name an assistant: none is known to use this search. */}
      <details>
        <summary style={{ padding: '12px 0', cursor: 'pointer' }}>How it works</summary>
        <s-stack direction="block" gap="base">
          <s-ordered-list>
            <s-list-item>A shopper asks an AI assistant for something like &ldquo;black sunglasses I can try on&rdquo;.</s-list-item>
            <s-list-item>The assistant searches frames from stores that use AR Try-on.</s-list-item>
            <s-list-item>
              If yours match, it can show the photo, price and store name, with links to your
              product page and the try-on.
            </s-list-item>
          </s-ordered-list>
          <s-paragraph>
            <strong>What we share:</strong> only details already public on your store: product name,
            photo, price, availability and links. Never customer or order data.
          </s-paragraph>
          <s-paragraph>
            <strong>Which frames:</strong> published products that are in stock and have a finished
            3D model.
          </s-paragraph>
          <s-paragraph><strong>Cost:</strong> included in your plan.</s-paragraph>
          <s-paragraph>
            <strong>What to expect:</strong> this is new and few assistants use it yet, so visits may
            be low at first. They show as &ldquo;AI agents&rdquo; in &ldquo;Try-on page visits&rdquo; on this page.
          </s-paragraph>
          <s-paragraph>
            <strong>If you turn it off:</strong> your frames leave this search within a few minutes.
            Try-on on your store keeps working. AI assistants can still find your public product
            pages in other ways. If you turn it back on, your frames return within a day.
          </s-paragraph>
        </s-stack>
      </details>
      {listed === false && <s-paragraph>Your frames come back to AI shopping search within a day.</s-paragraph>}
      {unknown && <s-paragraph>We couldn&apos;t load this setting. Refresh to try again.</s-paragraph>}
      {error && <s-paragraph>{error}</s-paragraph>}
      <noscript><button type="submit">Save</button></noscript>
    </form>
  )
}
