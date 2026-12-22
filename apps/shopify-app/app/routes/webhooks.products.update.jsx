import { authenticate, unauthenticated } from "../shopify.server.js";
import db from "../db.server.js";
import { syncCatalogItems } from "../tryonCatalog.server.js";
import { isOptedOut } from "../agentListing.server.js";

/**
 * A product changed in Shopify: refresh its row in the try-on catalog, but only
 * if the merchant has try-on on it. Never fails once authenticated -- a missed
 * update is repaired by the daily sweep, and a 5xx would only make Shopify retry
 * (and eventually drop the subscription).
 *
 * Admin calls go through unauthenticated.admin(shop), which refreshes an
 * expiring offline token; authenticate.webhook's session is not used for that
 * (see the note in shopify.server.js).
 */
export const action = async ({ request }) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  try {
    const productId = payload?.admin_graphql_api_id ?? `gid://shopify/Product/${payload?.id}`;
    const mapping = await db.productMapping.findUnique({
      where: { shop_productId: { shop, productId } },
    });
    if (!mapping) return new Response();
    if (await isOptedOut(db, shop)) return new Response();
    const session = await db.session.findFirst({ where: { shop, isOnline: false } });
    if (!session) return new Response();
    const { admin } = await unauthenticated.admin(shop);
    await syncCatalogItems(admin, db, shop, [productId]);
  } catch (error) {
    console.error(`${topic} catalog sync failed for ${shop}`, error);
  }
  return new Response();
};
