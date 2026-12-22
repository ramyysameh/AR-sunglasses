import { authenticate } from "../shopify.server.js";
import db from "../db.server.js";
import { deleteCatalogItems } from "../tryonCatalog.server.js";

/**
 * A product was deleted in Shopify: drop it from the try-on catalog. Always 200
 * once authenticated; the daily sweep removes anything this misses.
 */
export const action = async ({ request }) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  try {
    const productId = payload?.admin_graphql_api_id ?? `gid://shopify/Product/${payload?.id}`;
    await deleteCatalogItems(db, shop, [productId]);
  } catch (error) {
    console.error(`${topic} catalog delete failed for ${shop}`, error);
  }
  return new Response();
};
