-- Agent search: a copy of each try-on product's public listing data, a per-store
-- listing switch, and a cron resume cursor.
-- Additive only: three new tables, nothing existing changes.
CREATE TABLE "TryonCatalogItem" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "vendor" TEXT NOT NULL DEFAULT '',
    "productType" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "imageUrl" TEXT,
    "minPrice" DECIMAL(12,2) NOT NULL,
    "maxPrice" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL,
    "onlineStoreUrl" TEXT NOT NULL,
    "storeName" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TryonCatalogItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ShopSetting" (
    "shop" TEXT NOT NULL,
    "listedInAgentSearch" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopSetting_pkey" PRIMARY KEY ("shop")
);

CREATE TABLE "CronCursor" (
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CronCursor_pkey" PRIMARY KEY ("name")
);

CREATE UNIQUE INDEX "TryonCatalogItem_shop_productId_key" ON "TryonCatalogItem"("shop", "productId");

CREATE INDEX "TryonCatalogItem_shop_idx" ON "TryonCatalogItem"("shop");
