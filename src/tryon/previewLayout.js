/**
 * The merchant's "Open on this computer" link from the admin carries
 * ?src=preview. On a wide desktop window that opens the try-on in a full tab,
 * where the camera view would stretch edge to edge. Marking the page lets
 * style.css frame it as a centred portrait panel shaped like the storefront
 * dialog (2:3). Storefront embeds never pass src=preview, so they are
 * unaffected, and narrow screens (phones) stay full-bleed via the media query.
 * @param {URLSearchParams} params
 * @param {{ classList: { add(name: string): void } }} body
 * @returns {boolean} whether the preview layout was applied
 */
export function applyPreviewLayout(params, body) {
  if (params.get('src') !== 'preview') return false
  body.classList.add('is-preview')
  return true
}
