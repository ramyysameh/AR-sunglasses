-- Custom engraving (per-shop feature): templates, shopper designs, request counter.
CREATE TABLE "EngraveTemplate" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "shape" TEXT NOT NULL,
    "outerWmm" DOUBLE PRECISION NOT NULL,
    "outerHmm" DOUBLE PRECISION NOT NULL,
    "areaWmm" DOUBLE PRECISION NOT NULL,
    "areaHmm" DOUBLE PRECISION NOT NULL,
    "holeDmm" DOUBLE PRECISION,
    "holeOffsetMm" DOUBLE PRECISION,
    "border" TEXT NOT NULL DEFAULT 'none',
    "includeOutline" BOOLEAN NOT NULL DEFAULT true,
    "mirror" BOOLEAN NOT NULL DEFAULT false,
    "hairlineMm" DOUBLE PRECISION NOT NULL DEFAULT 0.1,
    "rimFontMm" DOUBLE PRECISION NOT NULL DEFAULT 2.6,
    "backOptionName" TEXT,
    "backEngravedValue" TEXT,
    "backBlankValue" TEXT,
    "modelPhotoRef" TEXT,
    "modelEllipse" JSONB,
    "closeupPhotoRef" TEXT,
    "closeupMark" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EngraveTemplate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EngraveDesign" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "token" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "front" JSONB NOT NULL,
    "back" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'preview',
    "keep" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "inCartAt" TIMESTAMP(3),

    CONSTRAINT "EngraveDesign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EngraveAttempt" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EngraveAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EngraveTemplate_shop_productId_key" ON "EngraveTemplate"("shop", "productId");

CREATE UNIQUE INDEX "EngraveDesign_token_key" ON "EngraveDesign"("token");

CREATE UNIQUE INDEX "EngraveDesign_code_key" ON "EngraveDesign"("code");

CREATE INDEX "EngraveDesign_shop_status_createdAt_idx" ON "EngraveDesign"("shop", "status", "createdAt");

CREATE INDEX "EngraveAttempt_shop_createdAt_idx" ON "EngraveAttempt"("shop", "createdAt");

CREATE INDEX "EngraveAttempt_clientKey_kind_createdAt_idx" ON "EngraveAttempt"("clientKey", "kind", "createdAt");
