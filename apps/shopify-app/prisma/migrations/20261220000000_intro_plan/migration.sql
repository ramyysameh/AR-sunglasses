-- Half-price first-month plans: flag + end of the half-price month.
ALTER TABLE "ShopSubscription" ADD COLUMN "onIntroPlan" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ShopSubscription" ADD COLUMN "introEndsAt" TIMESTAMP(3);
