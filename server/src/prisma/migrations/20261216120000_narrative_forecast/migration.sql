CREATE TABLE "NarrativeForecast" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "novelId" TEXT NOT NULL,
 "divergence" TEXT NOT NULL,
 "horizon" INTEGER NOT NULL,
 "baseChapter" INTEGER NOT NULL,
 "branchCount" INTEGER NOT NULL,
 "contextFingerprint" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'active',
 "branchesJson" TEXT NOT NULL DEFAULT '[]',
 "provider" TEXT,
 "model" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "NarrativeForecast_novelId_status_createdAt_idx" ON "NarrativeForecast"("novelId", "status", "createdAt");
