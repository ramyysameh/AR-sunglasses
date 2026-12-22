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
      {listed === false && <s-paragraph>Your frames come back to AI shopping search within a day.</s-paragraph>}
      {unknown && <s-paragraph>We couldn&apos;t load this setting. Refresh to try again.</s-paragraph>}
      {error && <s-paragraph>{error}</s-paragraph>}
      <noscript><button type="submit">Save</button></noscript>
    </form>
  )
}
