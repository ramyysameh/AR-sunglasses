/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import ModelViewer from './ModelViewer'
import { Pager } from './BulkPicker'
import { TABS, batchProgress, failureText, makingText, pausedMessage } from '../bulkView'

const EMPTY = {
  review: 'No models to review right now.',
  making: 'No models are being made right now.',
  waiting: 'No products are waiting.',
  failed: 'Nothing has failed.',
  saved: 'No models saved from this batch yet.',
}

/** The batch: counts as tabs, one page of the open tab, and what can be done with it. */
export default function BulkProgress({ view, tab, limits, paused, busyIds, saving, onTab, onPage, onSave, onSaveAll, onRetry, onRetryAll, onDiscard, onCancel, onClear }) {
  const { counts, items } = view
  const pause = pausedMessage(paused, limits)
  const working = counts.waiting + counts.making > 0
  const progress = batchProgress(counts)

  return (
    <s-stack direction="block" gap="base">
      <s-stack direction="block" gap="small-200">
        <s-text type="strong">{progress.text}</s-text>
        <div
          className="workspace-plan-track"
          role="progressbar"
          aria-label="Batch progress"
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-valuenow={progress.finished}
          aria-valuetext={progress.text}
        >
          <div className="workspace-plan-fill" style={{ width: `${progress.percent}%` }} />
        </div>
      </s-stack>
      {pause && <s-banner tone="warning">{pause}</s-banner>}
      {working && !pause && (
        <s-paragraph color="subdued">
          Each model takes a few minutes. You can close this page; the batch carries on without it.
        </s-paragraph>
      )}
      <div className="bulk-tabs" role="group" aria-label="Show">
        {TABS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => onTab(id)}>
            {label} <span>{counts[id]}</span>
          </button>
        ))}
      </div>

      <s-stack direction="inline" gap="small-200" alignItems="center">
        {tab === 'review' && counts.review > 0 && (
          <s-button variant="primary" disabled={Boolean(saving)} onClick={onSaveAll}>
            {saving ? `Saving ${saving.done} of ${saving.total}…` : `Save all ${counts.review}`}
          </s-button>
        )}
        {tab === 'failed' && counts.failed > 0 && <s-button onClick={onRetryAll}>Try all again</s-button>}
        {tab === 'waiting' && counts.waiting > 0 && <s-button tone="critical" onClick={onCancel}>Cancel what is waiting</s-button>}
        {(tab === 'saved' || tab === 'failed') && counts.saved + counts.failed > 0 && (
          <s-button variant="tertiary" onClick={onClear}>Clear finished from this list</s-button>
        )}
      </s-stack>

      {items.length === 0 && <s-text color="subdued">{EMPTY[tab]}</s-text>}
      <ul className={tab === 'review' ? 'bulk-cards' : 'bulk-list'} aria-label={TABS.find(({ id }) => id === tab).label}>
        {items.map((item) => {
          const busy = Boolean(saving) || busyIds.has(item.id)
          if (item.state === 'review') {
            return (
              <li key={item.id}>
                <ModelViewer src={item.previewUrl} alt={`3D model of ${item.title}`} height={180} expandable />
                <span className="workspace-long-text"><strong>{item.title}</strong></span>
                <s-stack direction="inline" gap="small-300">
                  <s-button variant="primary" disabled={busy} accessibilityLabel={`Save ${item.title}`} onClick={() => onSave(item)}>Save</s-button>
                  <s-button disabled={busy} accessibilityLabel={`Make ${item.title} again`} onClick={() => onRetry(item)}>Make again</s-button>
                  <s-button variant="tertiary" tone="critical" disabled={busy} accessibilityLabel={`Discard ${item.title}`} onClick={() => onDiscard(item)}>Discard</s-button>
                </s-stack>
              </li>
            )
          }
          return (
            <li key={item.id}>
              <div className="bulk-row">
                {item.imageUrl
                  ? <img src={item.imageUrl} alt="" width="40" height="40" loading="lazy" />
                  : <span className="workspace-product-placeholder" aria-hidden="true"></span>}
                <span className="workspace-long-text">{item.title}</span>
                {item.state === 'making' && <s-text color="subdued">{makingText(item)}</s-text>}
                {item.state === 'failed' && <s-text color="subdued">{failureText(item.error)}</s-text>}
                {item.state === 'failed' && (
                  <s-button disabled={busy} accessibilityLabel={`Try ${item.title} again`} onClick={() => onRetry(item)}>Try again</s-button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {view.pages > 1 && <Pager page={view.page} pages={view.pages} onPage={onPage} />}
    </s-stack>
  )
}
