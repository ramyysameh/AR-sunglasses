/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import { useEffect, useRef, useState } from 'react'

const COPIED_MS = 2000

// Resolves true when the link reached the clipboard. Clipboard access can be
// refused (permissions, insecure frame), which must not throw into the UI.
export async function copyShopperLink(link) {
  try {
    await navigator.clipboard.writeText(link)
    return true
  } catch {
    return false
  }
}

// A plain <button>: React 18 silently drops onClick on Polaris s-* elements in
// this app, so the Copy control cannot be an s-button.
export function CopyButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  async function handleCopy() {
    if (!(await copyShopperLink(text))) return
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), COPIED_MS)
  }

  return (
    <button type="button" className="workspace-copy-button" onClick={handleCopy}>
      {copied ? 'Copied' : label}
    </button>
  )
}

export default function ShopperLinkCopy({ link, paid = true }) {
  if (!link) return null

  return (
    <span className="workspace-shopper-link">
      <s-text color="subdued">Shopper link</s-text>
      <a className="workspace-shopper-link-url" href={link} target="_blank" rel="noreferrer">{link}</a>
      <CopyButton text={link} />
      {!paid && <s-text color="subdued">Works once a plan is chosen</s-text>}
    </span>
  )
}
