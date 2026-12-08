-- CreateTable
CREATE TABLE "OpenAiUsage" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedInputTokens" INTEGER NOT NULL DEFAULT 0,
    "inputImageTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputImageTokens" INTEGER NOT NULL DEFAULT 0,
    "containers" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OpenAiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OpenAiUsage_ref_key" ON "OpenAiUsage"("ref");

-- CreateIndex
CREATE INDEX "OpenAiUsage_shop_createdAt_idx" ON "OpenAiUsage"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "OpenAiUsage_createdAt_idx" ON "OpenAiUsage"("createdAt");
