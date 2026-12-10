-- CreateEnum
CREATE TYPE "ProactivityReminderKind" AS ENUM ('ONE_TIME', 'RECURRING');

-- CreateEnum
CREATE TYPE "ProactivityReminderStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "SystemEventStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "ProactivityNotificationSeverity" AS ENUM ('INFO', 'WARNING', 'ERROR');

-- CreateEnum
CREATE TYPE "ProactivityFindingState" AS ENUM ('OPEN', 'RESOLVED');

-- CreateTable
CREATE TABLE "ProactivitySchedule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProactivitySchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProactivityReminder" (
    "id" TEXT NOT NULL,
    "kind" "ProactivityReminderKind" NOT NULL,
    "dueAt" TIMESTAMP(3),
    "recurrence" JSONB,
    "sourceTaskId" TEXT,
    "sourceMessageId" TEXT,
    "status" "ProactivityReminderStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProactivityReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProactivityScheduleOccurrence" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "occurrenceKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProactivityScheduleOccurrence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemEvent" (
    "id" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" "SystemEventStatus" NOT NULL DEFAULT 'PENDING',
    "matchedRuleId" TEXT,
    "action" TEXT,
    "result" JSONB,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "SystemEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProactivityNotification" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "severity" "ProactivityNotificationSeverity" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "delivered" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProactivityNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProactivityFinding" (
    "id" TEXT NOT NULL,
    "condition" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "state" "ProactivityFindingState" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "ProactivityFinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "match" JSONB,
    "action" TEXT NOT NULL,
    "params" JSONB,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProactivityStoredIntent" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProactivityStoredIntent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProactivitySchedule_enabled_idx" ON "ProactivitySchedule"("enabled");

-- CreateIndex
CREATE INDEX "ProactivityReminder_status_idx" ON "ProactivityReminder"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ProactivityScheduleOccurrence_occurrenceKey_key" ON "ProactivityScheduleOccurrence"("occurrenceKey");

-- CreateIndex
CREATE INDEX "ProactivityScheduleOccurrence_scheduleId_idx" ON "ProactivityScheduleOccurrence"("scheduleId");

-- CreateIndex
CREATE UNIQUE INDEX "SystemEvent_idempotencyKey_key" ON "SystemEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SystemEvent_status_idx" ON "SystemEvent"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ProactivityNotification_dedupeKey_key" ON "ProactivityNotification"("dedupeKey");

-- CreateIndex
CREATE INDEX "ProactivityNotification_createdAt_idx" ON "ProactivityNotification"("createdAt");


-- CreateTable
CREATE TABLE "StandingInstruction" (
    "id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StandingInstruction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StandingInstruction_path_key" ON "StandingInstruction"("path");
