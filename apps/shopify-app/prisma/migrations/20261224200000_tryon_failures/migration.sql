-- Anonymous daily counts of try-ons that went wrong, per store and reason.
-- Additive only: one new table, nothing existing changes.
CREATE TABLE "TryonFailure" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TryonFailure_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TryonFailure_shop_day_reason_key" ON "TryonFailure"("shop", "day", "reason");

CREATE INDEX "TryonFailure_day_idx" ON "TryonFailure"("day");
