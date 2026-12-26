/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import { rate, summaryLine } from '../analyticsView'

const PERIODS = [7, 30, 90]
const number = (value) => value.toLocaleString('en-US')
const share = (count, total) => (total === 0 ? '–' : `${number(count)} (${rate(count, total)})`)

const ROWS = [
  { label: 'Visitors', value: (group) => number(group.visitors) },
  { label: 'Added a try-on product to the cart', value: (group) => share(group.carts, group.visitors) },
  { label: 'Bought a try-on product', value: (group) => share(group.purchases, group.visitors) },
]

/** The two groups side by side, with what the numbers can and cannot say. */
export default function TryonResults({ totals, days, onPeriod }) {
  return (
    <s-stack direction="block" gap="base">
      <div className="bulk-tabs" role="group" aria-label="Period">
        {PERIODS.map((period) => (
          <button key={period} type="button" aria-pressed={days === period} onClick={() => onPeriod(period)}>
            Last {period} days
          </button>
        ))}
      </div>
      <s-text type="strong">{summaryLine(totals)}</s-text>
      <div className="tryon-results">
        <table>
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
                <td>{value(totals.used)}</td>
                <td>{value(totals.notUsed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <s-unordered-list>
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
      </s-unordered-list>
    </s-stack>
  )
}
