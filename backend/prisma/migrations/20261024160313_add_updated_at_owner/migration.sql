-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "ownerId" TEXT;

-- AlterTable
ALTER TABLE "Email" ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "Campaign_ownerId_idx" ON "Campaign"("ownerId");
