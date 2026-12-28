import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import {
  MissingSessionStorageError,
  MissingSessionTableError,
  PrismaSessionStorage,
} from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";

/**
 * Session storage that recovers when the database was asleep at startup.
 *
 * Neon suspends the database when nobody uses it. The library checks for the
 * session table once, when the server starts, and keeps a failure for the life
 * of that server. So a server that started while the database was waking up
 * answered every admin page with "Application Error" (MissingSessionTableError)
 * long after the database was back (production, Dec 28 2026).
 *
 * Here a request that meets that failure checks the database again and carries
 * on if it answers. Repeating the operation is safe: the library raises these
 * two errors before it sends any query.
 */
class WakingSessionStorage extends PrismaSessionStorage {
  #recheck = null;

  constructor(client, options) {
    super(client, options);
    // Requests see the startup failure when they await it. If none arrives, it
    // must not surface as an unhandled rejection.
    this.ready?.catch?.(() => {});
  }

  async #whenReady(operation) {
    try {
      return await operation();
    } catch (error) {
      const notReady =
        error instanceof MissingSessionTableError ||
        error instanceof MissingSessionStorageError;
      if (!notReady) throw error;

      // Requests that arrive together share one check.
      this.#recheck ??= this.isReady().finally(() => {
        this.#recheck = null;
      });
      if (!(await this.#recheck)) throw error;
      return operation();
    }
  }

  storeSession(session) {
    return this.#whenReady(() => super.storeSession(session));
  }

  loadSession(id) {
    return this.#whenReady(() => super.loadSession(id));
  }

  deleteSession(id) {
    return this.#whenReady(() => super.deleteSession(id));
  }

  deleteSessions(ids) {
    return this.#whenReady(() => super.deleteSessions(ids));
  }

  findSessionsByShop(shop) {
    return this.#whenReady(() => super.findSessionsByShop(shop));
  }
}

// One storage instance shared by both shopifyApp instances below.
//
// Three tries two seconds apart, instead of the library's two tries five
// seconds apart, notice a waking database sooner. With the database down, one
// check takes about 21 s (Prisma waits 5 s per connection), so the startup
// check plus one recheck still fit in the 60 s limit some routes set.
const prismaSessionStorage = new WakingSessionStorage(prisma, {
  connectionRetries: 3,
  connectionRetryIntervalMs: 2000,
});

const appConfig = () => ({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October25,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: prismaSessionStorage,
  distribution: AppDistribution.AppStore,
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

const shopify = shopifyApp(appConfig());

/**
 * Webhooks authenticate through a second instance with offline-token refresh
 * OFF. Same key, secret and session storage, so HMAC validation is the
 * library's own and unchanged.
 *
 * Why: with expiringOfflineAccessTokens on, authenticate.webhook refreshes the
 * stored offline token whenever it is expired or within 5 minutes of expiry --
 * before our handler runs. Offline tokens live ~1 hour, so almost every stored
 * session is expired, and after an uninstall Shopify refuses the refresh. The
 * library turns that into a 500, so app/uninstalled failed (Dev Dashboard,
 * Nov 27 2026: 33% webhook failure rate), the dead session was never deleted,
 * and every later webhook for the shop -- the cancel-on-uninstall
 * app_subscriptions/update, shop/redact 48h later -- would hit the same 500.
 *
 * Most webhook handlers never call the Admin API (they read shop, topic,
 * payload and, for scopes_update, session.id), so they do not need a fresh
 * token. The exception is products/update, which calls the Admin API through
 * unauthenticated.admin(shop); that path refreshes the token itself. Any new
 * handler that needs the Admin API must do the same.
 */
const webhookShopify = shopifyApp({
  ...appConfig(),
  future: { ...appConfig().future, expiringOfflineAccessTokens: false },
});

export default shopify;
export const apiVersion = ApiVersion.October25;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = {
  ...shopify.authenticate,
  webhook: webhookShopify.authenticate.webhook,
};
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
