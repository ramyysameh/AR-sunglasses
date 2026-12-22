-- Shopper try-on page: anonymous daily visit counts per store and source.
-- Additive only: one new table, nothing existing changes.
CREATE TABLE "TryonPageVisit" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TryonPageVisit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TryonPageVisit_shop_day_source_key" ON "TryonPageVisit"("shop", "day", "source");

CREATE INDEX "TryonPageVisit_shop_day_idx" ON "TryonPageVisit"("shop", "day");
