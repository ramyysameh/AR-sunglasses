/* eslint-disable react/prop-types -- loader-shaped data, same as the other workspace panels */

const numericId = (productId) => /(\d+)$/.exec(productId ?? '')?.[1] ?? ''

/** The one link a product row offers, by setup state. */
export function rowAction(product) {
  const href = `/app/engraving/${numericId(product.productId)}`
  if (product.setup === 'none') return { label: 'Set up', href }
  if (product.setup === 'partial') return { label: 'Finish setup', href }
  return { label: 'Edit', href }
}

function ProductThumb({ product }) {
  if (product.image) return <s-thumbnail src={product.image} alt={product.title} size="small"></s-thumbnail>
  return <div className="workspace-product-placeholder" role="img" aria-label={`No image available for ${product.title}`}></div>
}

function StatusCell({ product }) {
  if (product.setup === 'none') return <s-text color="subdued">Not set up</s-text>
  if (product.setup === 'partial') return <s-badge tone="warning">Setup not finished</s-badge>
  return <s-badge tone={product.enabled ? 'success' : 'neutral'}>{product.enabled ? 'On' : 'Off'}</s-badge>
}

/**
 * Workspace card for custom engraving: each product's setup state and a link
 * to its setup page, plus the shoppers' designs. Rendered only for shops that
 * have the feature (panel is null otherwise). Links only, no s-* events.
 */
export default function EngravingCard({ panel }) {
  if (!panel) return null
  return (
    <s-section heading="Custom engraving" padding="none">
      <s-box padding="base">
        <s-stack direction="block" gap="small-200">
          <s-paragraph>
            Shoppers design the engraving for a piece (a name, a date, or a photo turned into line art) and see it on
            the piece before adding it to the cart. Set up each piece once: its real size, two photos, and where the
            piece is in each photo.
          </s-paragraph>
          <s-paragraph>
            <s-link href="/app/designs">Custom designs</s-link>: shoppers&apos; designs that reached the cart, with
            the files for your workshop.
          </s-paragraph>
          {panel.hasMore && (
            <s-paragraph color="subdued">Showing your first {panel.products.length} products.</s-paragraph>
          )}
        </s-stack>
      </s-box>
      {panel.products.length === 0 ? (
        <s-box padding="base"><s-paragraph>Add products to your store to set up custom engraving.</s-paragraph></s-box>
      ) : (
        <s-table variant="auto">
          <s-table-header-row>
            <s-table-header listSlot="primary">Product</s-table-header>
            <s-table-header>Engraving</s-table-header>
            <s-table-header>Action</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {panel.products.map((product) => {
              const action = rowAction(product)
              return (
                <s-table-row key={product.productId}>
                  <s-table-cell>
                    <s-stack className="workspace-product-cell" direction="inline" gap="small-500" alignItems="center">
                      <ProductThumb product={product} />
                      <s-text type="strong">{product.title}</s-text>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell><StatusCell product={product} /></s-table-cell>
                  <s-table-cell><s-link href={action.href}>{action.label}</s-link></s-table-cell>
                </s-table-row>
              )
            })}
          </s-table-body>
        </s-table>
      )}
    </s-section>
  )
}
