-- The variants of a product that try-on is for (ProductVariant GIDs). Empty
-- means every variant, which is what every existing mapping meant, so nothing
-- changes on storefronts until a merchant narrows a product down.
ALTER TABLE "ProductMapping" ADD COLUMN "variantIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
