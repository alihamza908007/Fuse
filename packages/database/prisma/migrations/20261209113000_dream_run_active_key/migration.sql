-- AlterTable
ALTER TABLE "DreamRun" ADD COLUMN "activeKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "DreamRun_activeKey_key" ON "DreamRun"("activeKey");
