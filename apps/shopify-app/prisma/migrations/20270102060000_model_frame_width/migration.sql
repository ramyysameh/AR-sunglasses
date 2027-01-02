-- The real frame's width in mm, typed by the merchant on the model's card on the
-- Models page. Empty for existing models, so nothing changes on storefronts.
ALTER TABLE "ModelAsset" ADD COLUMN "frameWidthMm" INTEGER;
