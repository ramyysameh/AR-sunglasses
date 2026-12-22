/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
const SOURCE_NAMES = {
  chatgpt: 'ChatGPT',
  perplexity: 'Perplexity',
  gemini: 'Gemini',
  claude: 'Claude',
  copilot: 'Copilot',
  google: 'Google',
  bing: 'Bing',
  agent: 'AI agents',
  store: 'your product pages',
  direct: 'direct',
  other: 'other',
}

const TOP_SOURCES = 4

// null when there is nothing to report: a new feature should not announce zero.
export function visitsLineText(visits) {
  const total = visits?.total
  if (!Number.isFinite(total) || total <= 0) return null
  const parts = Object.entries(visits.bySource ?? {})
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_SOURCES)
    .map(([source, count]) => `${SOURCE_NAMES[source] ?? source} ${count}`)
  const base = `Try-on page visits, last 30 days: ${total}`
  return parts.length ? `${base} (${parts.join(', ')})` : base
}

export default function ShopperVisitsLine({ visits }) {
  const text = visitsLineText(visits)
  if (!text) return null
  return <s-paragraph>{text}</s-paragraph>
}
