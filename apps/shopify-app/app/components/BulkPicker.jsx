/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import { useState } from 'react'
import { batchSummary, candidateNote, etaMessage } from '../bulkView'

const PAGE = 50

/**
 * The catalogue list of Create in bulk. Rows use native checkboxes: React 18
 * drops onChange on Polaris s-* elements.
 */
export default function BulkPicker({ products, ticked, limits, loading, starting, onToggle, onTickAll, onUntickAll, onStart }) {
  const [page, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(products.length / PAGE))
  const current = Math.min(page, pages - 1)
  const eta = etaMessage(ticked.size, limits)

  return (
    <s-stack direction="block" gap="base">
      <s-text>{batchSummary(products)}{loading ? ' Still reading your catalogue…' : ''}</s-text>
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <s-button disabled={starting} onClick={onTickAll}>Tick all that can be made</s-button>
        <s-button disabled={starting || ticked.size === 0} onClick={onUntickAll}>Untick all</s-button>
      </s-stack>
      <ul className="bulk-list" aria-label="Products">
        {products.slice(current * PAGE, (current + 1) * PAGE).map((product) => {
          const note = candidateNote(product.status)
          return (
            <li key={product.productId}>
              <label className={note ? 'is-off' : undefined}>
                <input
                  type="checkbox"
                  checked={ticked.has(product.productId)}
                  disabled={Boolean(note) || starting}
                  onChange={() => onToggle(product.productId)}
                />
                {product.imageUrl
                  ? <img src={product.imageUrl} alt="" width="40" height="40" loading="lazy" />
                  : <span className="workspace-product-placeholder" aria-hidden="true"></span>}
                <span className="workspace-long-text">{product.title}</span>
                {note && <s-text color="subdued">{note}</s-text>}
              </label>
            </li>
          )
        })}
      </ul>
      {pages > 1 && <Pager page={current} pages={pages} onPage={setPage} />}
      {eta && <s-paragraph color="subdued">{eta}</s-paragraph>}
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <s-button
          variant="primary"
          disabled={starting || ticked.size === 0}
          {...(starting ? { loading: true } : {})}
          onClick={onStart}
        >
          {ticked.size === 0 ? 'Create models' : `Create ${ticked.size} ${ticked.size === 1 ? 'model' : 'models'}`}
        </s-button>
        <s-text color="subdued">Nothing goes live until you save it.</s-text>
      </s-stack>
    </s-stack>
  )
}

export function Pager({ page, pages, onPage }) {
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-button disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</s-button>
      <s-text>Page {page + 1} of {pages}</s-text>
      <s-button disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>Next</s-button>
    </s-stack>
  )
}
