-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN "requestedSkills" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- CreateEnum
CREATE TYPE "SkillSource" AS ENUM ('BUILTIN', 'IMPORTED', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "SkillMatchReason" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "SkillUsageOutcome" AS ENUM ('UNKNOWN', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "McpTransport" AS ENUM ('STDIO', 'HTTP');

-- CreateEnum
CREATE TYPE "McpServerStatus" AS ENUM ('UNKNOWN', 'TEST_SUCCEEDED', 'ERROR');

-- CreateTable
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "version" TEXT,
    "license" TEXT,
    "source" "SkillSource" NOT NULL,
    "originPath" TEXT,
    "storagePath" TEXT,
    "instructions" TEXT NOT NULL,
    "allowedTools" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "metadata" JSONB,
    "permissions" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "contentHash" TEXT NOT NULL,
    "bundleHash" TEXT NOT NULL,
    "embeddingModel" TEXT,
    "embeddedAt" TIMESTAMP(3),
    "importedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Skill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkillUsage" (
    "id" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "taskId" TEXT,
    "matchedBy" "SkillMatchReason" NOT NULL,
    "outcome" "SkillUsageOutcome" NOT NULL DEFAULT 'UNKNOWN',
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SkillUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpServer" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "transport" "McpTransport" NOT NULL,
    "command" TEXT,
    "args" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "env" JSONB,
    "url" TEXT,
    "headers" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "authorizedAt" TIMESTAMP(3),
    "allowPrivateNetwork" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "configHash" TEXT NOT NULL,
    "previewTokenHash" TEXT,
    "previewRevision" INTEGER,
    "previewExpiresAt" TIMESTAMP(3),
    "toolsComplete" BOOLEAN NOT NULL DEFAULT false,
    "status" "McpServerStatus" NOT NULL DEFAULT 'UNKNOWN',
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpServer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpTool" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "exposedName" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "inputSchema" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "exposable" BOOLEAN NOT NULL DEFAULT true,
    "blockedReason" TEXT,
    "definitionHash" TEXT NOT NULL,
    "permissionVersion" INTEGER NOT NULL DEFAULT 0,
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpTool_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Skill_slug_key" ON "Skill"("slug");
CREATE UNIQUE INDEX "Skill_originPath_key" ON "Skill"("originPath");
CREATE UNIQUE INDEX "Skill_storagePath_key" ON "Skill"("storagePath");
CREATE INDEX "Skill_enabled_source_idx" ON "Skill"("enabled", "source");

-- CreateIndex
CREATE UNIQUE INDEX "SkillUsage_skillId_runId_key" ON "SkillUsage"("skillId", "runId");
CREATE INDEX "SkillUsage_skillId_createdAt_idx" ON "SkillUsage"("skillId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "McpServer_slug_key" ON "McpServer"("slug");
CREATE UNIQUE INDEX "McpServer_name_key" ON "McpServer"("name");
CREATE INDEX "McpServer_enabled_idx" ON "McpServer"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "McpTool_exposedName_key" ON "McpTool"("exposedName");
CREATE UNIQUE INDEX "McpTool_serverId_name_key" ON "McpTool"("serverId", "name");
