-- AlterTable
ALTER TABLE "SystemEvent" ADD COLUMN "claimedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "SystemEvent_status_claimedAt_idx" ON "SystemEvent"("status", "claimedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProactivityFinding_condition_sourceType_sourceId_key" ON "ProactivityFinding"("condition", "sourceType", "sourceId");
