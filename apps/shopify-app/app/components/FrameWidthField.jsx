/* eslint-disable react/prop-types -- plain JSX component, no PropTypes lib in use elsewhere */
import { useEffect, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { useAppBridge } from '@shopify/app-bridge-react'
import { describeFrameWidth, FRAME_WIDTH_MAX, FRAME_WIDTH_MIN } from '../modelSize'

const asText = (value) => (value === null || value === undefined ? '' : String(value))

// "Frame width" box for one Models card: the real frame's width in mm, or empty
// for the automatic fit. Saved when the merchant leaves the box or presses
// Enter, by ref: React 18 never delivers onChange from a Polaris element.
export default function FrameWidthField({ modelAssetId, modelName, saved }) {
  const fetcher = useFetcher()
  const shopify = useAppBridge()
  const fieldRef = useRef(null)
  const [value, setValue] = useState(asText(saved))
  const { submit } = fetcher

  // Follow the server once a save lands. A refused width stays in the box, next
  // to the reason, for the merchant to correct.
  useEffect(() => {
    setValue(asText(saved))
  }, [saved])

  useEffect(() => {
    if (fetcher.data?.frameWidthSaved) shopify.toast.show('Frame width saved')
  }, [fetcher.data, shopify])

  useEffect(() => {
    const field = fieldRef.current
    if (!field) return undefined
    const commit = () => {
      setValue(field.value)
      submit({ intent: 'set-frame-width', modelAssetId, frameWidthMm: field.value }, { method: 'POST' })
    }
    field.addEventListener('change', commit)
    return () => field.removeEventListener('change', commit)
  }, [modelAssetId, submit])

  return (
    // The group names the model: a Polaris field takes no label of its own for
    // screen readers, and every card has this same box.
    <div role="group" aria-label={modelName}>
      <s-number-field
        ref={fieldRef}
        label="Frame width"
        suffix="mm"
        min={FRAME_WIDTH_MIN}
        max={FRAME_WIDTH_MAX}
        step="1"
        value={value}
        details={describeFrameWidth(saved)}
        {...(fetcher.data?.error ? { error: fetcher.data.error } : {})}
      ></s-number-field>
    </div>
  )
}
