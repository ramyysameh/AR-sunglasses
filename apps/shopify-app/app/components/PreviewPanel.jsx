/* eslint-disable react/prop-types -- plain JSX component, no PropTypes lib in use elsewhere */
import ModelViewer from './ModelViewer'

// The storefront opens try-on in an in-page <dialog> sized 2:3 portrait, up to
// 92% of the viewport height (1100px max). The admin can't do the same: its
// iframe does not grant `camera`, so the preview must leave it. A real pop-up
// window with the storefront dialog's proportions is the closest match -- a
// full browser tab stretched the phone-first layout across a desktop screen.
export function previewPopupFeatures(screenInfo = {}) {
  const availWidth = screenInfo.availWidth || 1280
  const availHeight = screenInfo.availHeight || 800
  const height = Math.round(Math.min(availHeight * 0.92, 1100))
  const width = Math.min(Math.round((height * 2) / 3), availWidth)
  const left = Math.max(0, Math.round((screenInfo.availLeft || 0) + (availWidth - width) / 2))
  const top = Math.max(0, Math.round((screenInfo.availTop || 0) + (availHeight - height) / 2))
  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`
}

export function openPreviewPopup(url, win = window) {
  const popup = win.open(url, 'ar-tryon-preview', previewPopupFeatures(win.screen))
  // Pop-ups blocked: fall back to a new tab rather than doing nothing.
  if (!popup) win.open(url, '_blank', 'noopener')
  else popup.focus?.()
}

// Try-on is a phone experience and the merchant is at a desktop, so the QR is
// the primary affordance. Camera cannot work inside the admin iframe -- Shopify
// does not delegate the permission -- so both routes here leave the iframe.
//
// The loader treats QR/URL generation as best-effort (same posture as its
// metafield sync and product enrichment), so mapping.qr and mapping.previewUrl
// can be null here -- render the explanation without them rather than break.
export default function PreviewPanel({ mapping, showPhonePreview = true }) {
  return (
    <s-stack direction="block" gap="large-100">
      {showPhonePreview && (
        <s-stack direction="block" gap="base" alignItems="center">
          <s-heading>Try it on your phone</s-heading>
          <s-paragraph>Scan this code to open the camera try-on.</s-paragraph>
          {mapping.qr ? (
            <img src={mapping.qr} alt="QR code linking to the try-on preview" width="220" height="220" />
          ) : (
            <s-banner heading="Phone preview unavailable" tone="warning">
              Refresh the page and try again.
            </s-banner>
          )}
          {mapping.previewUrl && (
            <s-button icon="external" onClick={() => openPreviewPopup(mapping.previewUrl)}>
              Open on this computer
            </s-button>
          )}
        </s-stack>
      )}

      <s-stack direction="block" gap="base">
        <s-heading>Check the fit</s-heading>
        <ModelViewer
          src={`/models/${mapping.modelAssetId}.glb`}
          alt="Your glasses model"
        />
        <s-paragraph color="subdued">
          If the frames look too small or too large here, adjust Glasses size in the
          block settings in your theme editor.
        </s-paragraph>
      </s-stack>
    </s-stack>
  )
}
