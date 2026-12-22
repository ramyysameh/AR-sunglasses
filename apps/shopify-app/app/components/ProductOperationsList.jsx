/* eslint-disable react/prop-types -- plain JSX component, no PropTypes library in use */
import StatusBadge from './StatusBadge'
import ShopperLinkCopy from './ShopperLinkCopy'
import TopLevelAdminAction from './TopLevelAdminAction'
import { variantScopeLabel } from '../variantScope'

// Badges name the state; the Actions column names what to do about it. A
// badge reading "Add to theme" next to an "Add to theme" button said the same
// thing twice and never said what was actually wrong.
const STATUS_DETAILS = {
  live: { label: 'Live', tone: 'success' },
  'review-fit': { label: 'Needs fit review', tone: 'warning' },
  'add-to-theme': { label: 'Not live yet', tone: 'warning' },
  'model-issue': { label: 'Model issue', tone: 'critical' },
  'plan-limit': { label: 'Plan limit', tone: 'warning' },
}

// A status this build does not know about is reported as unknown rather than
// borrowed from another row type: labelling it "Plan limit" told merchants the
// wrong reason their try-on was not live.
const UNKNOWN_STATUS = { label: 'Needs attention', tone: 'warning' }

// An unpaid (Preview) shop's storefront hides try-on until it has a plan, so a
// row that would read "Live" is only visible through the signed preview link.
const PREVIEW_ONLY = { label: 'Preview only', tone: 'info' }

export function statusDetails(status, { paid = true } = {}) {
  if (!paid && status === 'live') return PREVIEW_ONLY
  return STATUS_DETAILS[status] ?? UNKNOWN_STATUS
}

export function filterWorkspaceMappings(mappings, { status, query }) {
  const needle = query.trim().toLocaleLowerCase()

  return mappings.filter((mapping) => {
    const statusMatch = status === 'all'
      || (status === 'live' ? mapping.status === 'live' : mapping.status !== 'live')
    const modelName = mapping.modelAsset?.displayName
      || mapping.modelAsset?.label
      || mapping.modelAsset?.originalFilename
      || mapping.modelAsset?.filename
      || ''
    const text = `${mapping.product?.title || ''} ${modelName}`.toLocaleLowerCase()
    return statusMatch && (!needle || text.includes(needle))
  })
}

export function primaryActionFor(mapping, pricingUrl) {
  if (mapping.status === 'live') return { id: 'preview', label: 'Preview' }
  if (mapping.status === 'add-to-theme') {
    return { id: 'theme', label: 'Turn on try-on', href: mapping.themeUrl }
  }
  if (mapping.status === 'review-fit') return { id: 'review-fit', label: 'Review fit' }
  if (mapping.status === 'model-issue') return { id: 'choose-model', label: 'Choose model' }
  if (
    mapping.status === 'plan-limit'
    && typeof pricingUrl === 'string'
    && pricingUrl.trim()
  ) {
    return { id: 'plans', label: 'View plans', href: pricingUrl }
  }
  return null
}

// Worth offering only when the product has more than its default variant, or
// when it is already narrowed (so a merchant can always widen it again).
export function hasVariantChoice(mapping) {
  if (mapping?.variantIds?.length) return true
  return mapping?.product?.hasOnlyDefaultVariant === false
}

function modelName(modelAsset) {
  return modelAsset?.displayName
    || modelAsset?.label
    || modelAsset?.originalFilename
    || modelAsset?.filename
    || 'Model unavailable'
}

function ProductImage({ product }) {
  const title = product?.title ?? 'Product unavailable'
  if (product?.imageUrl) {
    return (
      <s-thumbnail
        src={product.imageUrl}
        alt={product.imageAlt || title}
        size="small"
      ></s-thumbnail>
    )
  }

  // A plain div: Polaris renders <s-box> as display: contents, which ignored
  // the 40px size and left this placeholder invisible.
  return (
    <div
      className="workspace-product-placeholder"
      role="img"
      aria-label={`No image available for ${title}`}
    ></div>
  )
}

// Row actions are secondary on purpose: Polaris keeps one primary action per
// page, and on this page that is the page's Add try-on and the guide's next
// step. A primary button in every row flattened that hierarchy.
function PrimaryAction({ action, mapping, onPreview, onChangeModel, onReviewFit }) {
  if (!action) return null

  if (action.id === 'preview') {
    return (
      <s-button variant="secondary" onClick={() => onPreview(mapping)}>
        {action.label}
      </s-button>
    )
  }

  if (action.id === 'review-fit' && onReviewFit) {
    return (
      <s-button variant="secondary" onClick={() => onReviewFit(mapping)}>
        {action.label}
      </s-button>
    )
  }

  if (action.id === 'choose-model') {
    return (
      <s-button variant="secondary" onClick={() => onChangeModel(mapping)}>
        {action.label}
      </s-button>
    )
  }

  if ((action.id === 'theme' || action.id === 'plans') && action.href) {
    // Both destinations live in the Shopify admin and cannot be embedded in
    // this app's iframe. <s-button href target="_top"> does not reliably break
    // out of the frame -- App Bridge intercepts navigation from Polaris s-*
    // components -- so this row action used to render and do nothing.
    return (
      <TopLevelAdminAction
        href={action.href}
        variant="secondary"
        accessibilityLabel={action.label}
      >
        {action.label}
      </TopLevelAdminAction>
    )
  }

  return null
}

export default function ProductOperationsList({
  mappings,
  totalCount = mappings.length,
  pricingUrl,
  guidedMappingId = null,
  paid = true,
  onPreview,
  onChangeModel,
  onReviewFit,
  onRemove,
  // Optional: offered for products that have variants.
  onChooseVariants = null,
  // (slot) => filter bar. Rendered into s-table's filters slot, and above the
  // "no matches" message so a search that matches nothing can be undone.
  renderFilters = null,
}) {
  if (mappings.length === 0) {
    if (totalCount === 0) {
      return (
        <s-stack direction="block" gap="small-200">
          <s-text type="strong">Add try-on to your first product</s-text>
          <s-paragraph>Use Add try-on to choose frames and a product.</s-paragraph>
        </s-stack>
      )
    }
    return (
      <s-box padding="base">
        <s-stack direction="block" gap="base">
          {renderFilters?.()}
          <s-paragraph>No products match these filters.</s-paragraph>
        </s-stack>
      </s-box>
    )
  }

  return (
    <s-table variant="auto">
      {renderFilters?.('filters')}
      <s-table-header-row>
        <s-table-header listSlot="primary">Product</s-table-header>
        <s-table-header>Model</s-table-header>
        <s-table-header>Status</s-table-header>
        <s-table-header>Actions</s-table-header>
      </s-table-header-row>
      <s-table-body>
        {mappings.map((mapping) => {
          const title = mapping.product?.title ?? 'Product unavailable'
          const status = statusDetails(mapping.status, { paid })
          const primaryAction = mapping.id === guidedMappingId
            ? null
            : primaryActionFor(mapping, pricingUrl)

          return (
            <s-table-row key={mapping.id} className="workspace-row">
              <s-table-cell>
                <s-stack className="workspace-product-cell" direction="inline" gap="small-500" alignItems="center">
                  <ProductImage product={mapping.product} />
                  <s-stack direction="block" gap="none">
                    <s-text type="strong">{title}</s-text>
                    {variantScopeLabel(mapping.variantIds, mapping.product?.totalVariants) && (
                      <s-text color="subdued">
                        {variantScopeLabel(mapping.variantIds, mapping.product?.totalVariants)}
                      </s-text>
                    )}
                    {mapping.shopperLink && <ShopperLinkCopy link={mapping.shopperLink} paid={paid} />}
                  </s-stack>
                </s-stack>
              </s-table-cell>
              <s-table-cell><span className="workspace-long-text">{modelName(mapping.modelAsset)}</span></s-table-cell>
              <s-table-cell>
                <StatusBadge status={status} />
              </s-table-cell>
              <s-table-cell>
                <s-stack direction="inline" gap="small-500" alignItems="center">
                  <PrimaryAction
                    action={primaryAction}
                    mapping={mapping}
                    onPreview={onPreview}
                    onChangeModel={onChangeModel}
                    onReviewFit={onReviewFit}
                  />
                  <s-button
                    variant="tertiary"
                    icon="menu-vertical"
                    accessibilityLabel={`Actions for ${title}`}
                    commandFor={`workspace-actions-${mapping.id}`}
                  ></s-button>
                  <s-menu
                    id={`workspace-actions-${mapping.id}`}
                    accessibilityLabel={`Actions for ${title}`}
                  >
                    {/* The menu holds what the row button does not, so no
                        action appears twice in one row. */}
                    {primaryAction?.id !== 'preview' && (
                      <s-button icon="view" onClick={() => onPreview(mapping)}>Preview</s-button>
                    )}
                    {primaryAction?.id !== 'choose-model' && (
                      <s-button icon="edit" onClick={() => onChangeModel(mapping)}>Change model</s-button>
                    )}
                    {onChooseVariants && hasVariantChoice(mapping) && (
                      <s-button icon="variant" onClick={() => onChooseVariants(mapping)}>Choose variants</s-button>
                    )}
                    <s-button icon="delete" tone="critical" onClick={() => onRemove(mapping)}>
                      Remove try-on
                    </s-button>
                  </s-menu>
                </s-stack>
              </s-table-cell>
            </s-table-row>
          )
        })}
      </s-table-body>
    </s-table>
  )
}
