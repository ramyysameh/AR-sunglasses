-- One free AI model per shop domain, ever (try before choosing a plan). Holds
-- the shop domain and timestamps only, and is deliberately kept by shop/redact
-- (purgeShopData) so uninstalling and reinstalling can't reset the free model.
CREATE TABLE "FreeModelClaim" ("shop" TEXT PRIMARY KEY, "photoSetId" TEXT NOT NULL, "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "consumedAt" TIMESTAMP(3));
