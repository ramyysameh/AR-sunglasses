-- Try-on button clicks per store, product and day.
-- Additive only: one new table, nothing existing changes.
CREATE TABLE "TryonProductDay" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "productId" TEXT NOT NULL,
    "opens" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TryonProductDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TryonProductDay_shop_day_productId_key" ON "TryonProductDay"("shop", "day", "productId");

CREATE INDEX "TryonProductDay_day_idx" ON "TryonProductDay"("day");
