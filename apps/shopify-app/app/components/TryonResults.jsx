/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import { rate, summaryLine, tooEarly } from '../analyticsView'

const PERIODS = [7, 30, 90]
const number = (value) => value.toLocaleString('en-US')

const ROWS = [
  { label: 'Visitors', value: (group) => number(group.visitors) },
  { label: 'Added a try-on product to the cart', value: (group, share) => share(group.carts, group.visitors) },
  { label: 'Bought a try-on product', value: (group, share) => share(group.purchases, group.visitors) },
]

/** The two groups side by side, with what the numbers can and cannot say. */
export default function TryonResults({ totals, days, since, loading = false, onPeriod }) {
  const empty = totals.used.visitors + totals.notUsed.visitors === 0
  // Rates would invite the comparison the headline says is too early.
  const share = tooEarly(totals) ? number : (count, total) => `${rate(count, total)} (${number(count)})`
  return (
    <s-stack direction="block" gap="base">
      <s-stack direction="inline" gap="base" alignItems="center">
        <div className="bulk-tabs" role="group" aria-label="Period">
          {PERIODS.map((period) => (
            <button key={period} type="button" aria-pressed={days === period} onClick={() => onPeriod(period)}>
              Last {period} days
            </button>
          ))}
        </div>
        {since && (
          <s-text color="subdued">
            {`Counting since ${new Date(since).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}. Kept for 90 days.`}
          </s-text>
        )}
      </s-stack>
      <div className="tryon-results" aria-busy={loading}>
        {/* Not s-text type="strong": Polaris draws that at normal weight. */}
        <p aria-live="polite"><strong>{summaryLine(totals)}</strong></p>
        {!empty && <table>
          <thead>
            <tr>
              <td></td>
              <th scope="col">Used try-on</th>
              <th scope="col">Did not use try-on</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(({ label, value }) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{value(totals.used, share)}</td>
                <td>{value(totals.notUsed, share)}</td>
              </tr>
            ))}
          </tbody>
        </table>}
      </div>
      {!empty && <s-unordered-list>
        <s-list-item>
          Both groups are visitors who saw a product page with a try-on button. For those who used try-on, only what
          they did after opening it counts.
        </s-list-item>
        <s-list-item>
          The difference is not proof that try-on caused the sales. People who try a frame on may already have been
          more interested in buying.
        </s-list-item>
        <s-list-item>
          Visitors who did not allow analytics in your cookie banner are missing from both groups, so these numbers are
          lower than your real totals.
        </s-list-item>
      </s-unordered-list>}
    </s-stack>
  )
}
