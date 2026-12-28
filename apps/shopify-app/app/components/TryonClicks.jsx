/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import { useState } from 'react'

const FIRST = 10
const number = (value) => value.toLocaleString('en-US')
const counted = (count, word) => `${number(count)} ${word}${count === 1 ? '' : 's'}`

/** How often the try-on button was clicked on each product, most clicked first. */
export default function TryonClicks({ clicks, days, loading = false }) {
  const [all, setAll] = useState(false)
  const total = clicks.reduce((sum, row) => sum + row.clicks, 0)
  if (total === 0) return <s-paragraph>No clicks counted in the last {`${days} days.`}</s-paragraph>
  return (
    <s-stack direction="block" gap="base">
      <div className="tryon-results" aria-busy={loading}>
        <p><strong>{`${counted(total, 'click')} on ${counted(clicks.length, 'product')} in the last ${days} days`}</strong></p>
        <table>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Clicks</th>
            </tr>
          </thead>
          <tbody>
            {(all ? clicks : clicks.slice(0, FIRST)).map((row) => (
              <tr key={row.productId}>
                <th scope="row">{row.title ?? `Product ${row.productId.split('/').pop()}`}</th>
                <td>{number(row.clicks)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {clicks.length > FIRST && (
        <s-stack direction="inline">
          <s-button onClick={() => setAll(!all)}>{all ? `Show top ${FIRST}` : `Show all ${clicks.length} products`}</s-button>
        </s-stack>
      )}
      <s-text color="subdued">
        Every click counts, also when the same shopper clicks again. Shoppers who did not allow analytics in your cookie
        banner are missing.
      </s-text>
    </s-stack>
  )
}
