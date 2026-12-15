import { useCallback, useEffect, useRef } from 'react'
import { useFetcher } from 'react-router'
import { pickedVariantIds, pickerSelection, productIdQuery } from '../variantScope'

/**
 * "Choose variants" for a product that already has try-on: opens Shopify's
 * product picker on that one product with its current variants ticked, then
 * saves the new selection (intent=set-variants). Ticking the whole product
 * puts try-on back on every variant.
 */
export function useChooseVariants({ shopify, onDone }) {
  const fetcher = useFetcher()
  const pendingRef = useRef(null)

  useEffect(() => {
    const pending = pendingRef.current
    if (!pending || fetcher.state !== 'idle' || !fetcher.data || fetcher.data === pending.priorData) return
    pendingRef.current = null
    if (fetcher.data.variantsUpdated) {
      shopify.toast.show(fetcher.data.variantIds?.length ? 'Try-on variants updated' : 'Try-on is on every variant')
      onDone?.()
    } else if (fetcher.data.error) {
      shopify.toast.show(fetcher.data.error, { isError: true })
    }
  }, [fetcher.data, fetcher.state, onDone, shopify])

  return useCallback(async (mapping) => {
    if (!mapping?.productId || pendingRef.current) return
    const query = productIdQuery(mapping.productId)
    const selection = await shopify.resourcePicker({
      type: 'product',
      action: 'select',
      filter: { variants: true, ...(query ? { query } : {}) },
      selectionIds: [pickerSelection(mapping.productId, mapping.variantIds)],
    })
    const picked = selection?.find?.((item) => item?.id === mapping.productId)
    if (!picked) {
      // Cancelled, or (if the filter was ignored) a different product picked.
      if (selection?.length) shopify.toast.show('Choose variants of this product only.', { isError: true })
      return
    }
    pendingRef.current = { priorData: fetcher.data }
    fetcher.submit(
      {
        intent: 'set-variants',
        productId: mapping.productId,
        variantIds: JSON.stringify(pickedVariantIds(picked)),
      },
      { method: 'post' },
    )
  }, [fetcher, shopify])
}
