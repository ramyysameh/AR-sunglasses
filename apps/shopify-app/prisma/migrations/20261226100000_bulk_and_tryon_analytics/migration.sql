-- Bulk model creation and try-on analytics.
-- Additive only: two new tables and three new columns.
ALTER TABLE "ShopSetting"
    ADD COLUMN "analyticsSince" TIMESTAMP(3),
    ADD COLUMN "googleEvents" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "shopGid" TEXT;

CREATE TABLE "BulkItem" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "productHandle" TEXT,
    "imageUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "generationId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BulkItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BulkItem_shop_productId_key" ON "BulkItem"("shop", "productId");

CREATE INDEX "BulkItem_shop_status_createdAt_idx" ON "BulkItem"("shop", "status", "createdAt");

CREATE INDEX "BulkItem_status_idx" ON "BulkItem"("status");

CREATE TABLE "TryonVisitorDay" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "visitor" TEXT NOT NULL,
    "viewedAt" TIMESTAMP(3),
    "triedAt" TIMESTAMP(3),
    "cartAt" TIMESTAMP(3),
    "boughtAt" TIMESTAMP(3),

    CONSTRAINT "TryonVisitorDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TryonVisitorDay_shop_day_visitor_key" ON "TryonVisitorDay"("shop", "day", "visitor");

CREATE INDEX "TryonVisitorDay_day_idx" ON "TryonVisitorDay"("day");

CREATE INDEX "TryonVisitorDay_shop_visitor_idx" ON "TryonVisitorDay"("shop", "visitor");
