CREATE EXTENSION IF NOT EXISTS vector;

CREATE TYPE "MemorySensitivity" AS ENUM ('NORMAL', 'PRIVATE', 'SECRET');
CREATE TYPE "MemoryProposalOperation" AS ENUM ('CREATE', 'UPDATE', 'ARCHIVE');
CREATE TYPE "MemoryProposalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED');
CREATE TYPE "MemoryConflictStatus" AS ENUM ('OPEN', 'RESOLVED');

CREATE TABLE "MemoryDocument" (
  "id" TEXT NOT NULL,
  "relativePath" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "contentHash" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "mtimeMs" DOUBLE PRECISION NOT NULL,
  "importance" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  "sensitivity" "MemorySensitivity" NOT NULL DEFAULT 'NORMAL',
  "status" TEXT NOT NULL DEFAULT 'active',
  "embeddingModel" TEXT,
  "indexedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MemoryDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MemoryChunk" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "headingPath" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "startLine" INTEGER NOT NULL,
  "endLine" INTEGER NOT NULL,
  "content" TEXT NOT NULL,
  "embedding" vector(1024),
  "search_vector" tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, "content")) STORED,
  CONSTRAINT "MemoryChunk_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MemoryVersion" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "contentHash" TEXT NOT NULL,
  "snapshotPath" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MemoryVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MemoryProposal" (
  "id" TEXT NOT NULL,
  "operation" "MemoryProposalOperation" NOT NULL,
  "targetPath" TEXT NOT NULL,
  "proposedContent" TEXT,
  "rationale" TEXT NOT NULL,
  "evidence" JSONB NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL,
  "importance" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  "sensitivity" "MemorySensitivity" NOT NULL DEFAULT 'NORMAL',
  "status" "MemoryProposalStatus" NOT NULL DEFAULT 'PENDING',
  "sourceRunId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedAt" TIMESTAMP(3),
  CONSTRAINT "MemoryProposal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MemoryRetrievalLog" (
  "id" TEXT NOT NULL,
  "query" TEXT NOT NULL,
  "candidates" JSONB NOT NULL,
  "selected" JSONB NOT NULL,
  "runId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MemoryRetrievalLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MemoryConflict" (
  "id" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "paths" TEXT[] NOT NULL,
  "statements" JSONB NOT NULL,
  "status" "MemoryConflictStatus" NOT NULL DEFAULT 'OPEN',
  "resolution" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "MemoryConflict_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MemoryDocument_relativePath_key" ON "MemoryDocument"("relativePath");
CREATE INDEX "MemoryDocument_documentType_status_idx" ON "MemoryDocument"("documentType", "status");
CREATE INDEX "MemoryDocument_sensitivity_idx" ON "MemoryDocument"("sensitivity");
CREATE UNIQUE INDEX "MemoryChunk_documentId_ordinal_key" ON "MemoryChunk"("documentId", "ordinal");
CREATE INDEX "MemoryChunk_documentId_idx" ON "MemoryChunk"("documentId");
CREATE UNIQUE INDEX "MemoryVersion_documentId_version_key" ON "MemoryVersion"("documentId", "version");
CREATE INDEX "MemoryVersion_createdAt_idx" ON "MemoryVersion"("createdAt");
CREATE INDEX "MemoryProposal_status_createdAt_idx" ON "MemoryProposal"("status", "createdAt");
CREATE INDEX "MemoryProposal_targetPath_status_idx" ON "MemoryProposal"("targetPath", "status");
CREATE INDEX "MemoryRetrievalLog_createdAt_idx" ON "MemoryRetrievalLog"("createdAt");
CREATE INDEX "MemoryConflict_status_createdAt_idx" ON "MemoryConflict"("status", "createdAt");
CREATE INDEX "MemoryConflict_topic_status_idx" ON "MemoryConflict"("topic", "status");
CREATE INDEX "MemoryChunk_search_vector_idx" ON "MemoryChunk" USING GIN ("search_vector");
CREATE INDEX "MemoryChunk_embedding_hnsw_idx" ON "MemoryChunk" USING HNSW ("embedding" vector_cosine_ops);

ALTER TABLE "MemoryChunk" ADD CONSTRAINT "MemoryChunk_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MemoryDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemoryVersion" ADD CONSTRAINT "MemoryVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MemoryDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
