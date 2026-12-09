-- AlterTable
ALTER TABLE "MemoryVersion" ADD COLUMN "dreamRunId" TEXT;

-- AlterTable
ALTER TABLE "MemoryConflict" ADD COLUMN "dreamRunId" TEXT;

-- CreateIndex
CREATE INDEX "MemoryVersion_dreamRunId_createdAt_idx" ON "MemoryVersion"("dreamRunId", "createdAt");

-- CreateIndex
CREATE INDEX "MemoryConflict_dreamRunId_createdAt_idx" ON "MemoryConflict"("dreamRunId", "createdAt");

-- AddForeignKey
ALTER TABLE "MemoryVersion" ADD CONSTRAINT "MemoryVersion_dreamRunId_fkey" FOREIGN KEY ("dreamRunId") REFERENCES "DreamRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryConflict" ADD CONSTRAINT "MemoryConflict_dreamRunId_fkey" FOREIGN KEY ("dreamRunId") REFERENCES "DreamRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
