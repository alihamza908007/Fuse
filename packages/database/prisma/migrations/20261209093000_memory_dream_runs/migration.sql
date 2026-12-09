-- CreateEnum
CREATE TYPE "DreamRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DreamRunTrigger" AS ENUM ('MANUAL', 'SCHEDULED');

-- CreateTable
CREATE TABLE "DreamRun" (
    "id" TEXT NOT NULL,
    "status" "DreamRunStatus" NOT NULL DEFAULT 'QUEUED',
    "trigger" "DreamRunTrigger" NOT NULL DEFAULT 'MANUAL',
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "summary" TEXT,
    "statistics" JSONB,
    "error" TEXT,
    "rollbackManifest" JSONB,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DreamRun_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "MemoryProposal" ADD COLUMN "dreamRunId" TEXT;

-- CreateIndex
CREATE INDEX "DreamRun_status_createdAt_idx" ON "DreamRun"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DreamRun_createdAt_idx" ON "DreamRun"("createdAt");

-- AddForeignKey
ALTER TABLE "MemoryProposal" ADD CONSTRAINT "MemoryProposal_dreamRunId_fkey" FOREIGN KEY ("dreamRunId") REFERENCES "DreamRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
