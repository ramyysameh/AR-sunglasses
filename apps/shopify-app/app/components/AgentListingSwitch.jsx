/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */

// A native form and checkbox on purpose: React 18 drops onChange/onClick on
// Polaris s-* elements, so no handler may sit on one. The route passes
// onToggle to submit through its fetcher; without it the form posts normally.
export default function AgentListingSwitch({ listed, pending = false, error = null, onToggle }) {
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
      <input type="hidden" name="listed" value={listed ? 'false' : 'true'} />
      <label>
        <input
          type="checkbox"
          checked={listed}
          disabled={pending}
          onChange={(event) => event.currentTarget.form?.requestSubmit()}
        />
        {' '}List my try-on frames in AI shopping search
      </label>
      <s-paragraph>Lets AI shopping assistants find your try-on frames and send shoppers to them.</s-paragraph>
      {error && <s-paragraph>{error}</s-paragraph>}
      <noscript><button type="submit">Save</button></noscript>
    </form>
  )
}
