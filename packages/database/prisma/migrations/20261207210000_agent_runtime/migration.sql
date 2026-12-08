ALTER TABLE "AgentRun" DROP CONSTRAINT IF EXISTS "AgentRun_userMessageId_key";
ALTER TABLE "AgentRun"
  ADD COLUMN "regeneratesFromId" TEXT,
  ADD COLUMN "heartbeatAt" TIMESTAMP(3),
  ADD COLUMN "workerId" TEXT,
  ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "eventSequence" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "promptTokens" INTEGER,
  ADD COLUMN "completionTokens" INTEGER;

CREATE INDEX "AgentRun_status_availableAt_idx" ON "AgentRun"("status", "availableAt");
CREATE INDEX "AgentRun_heartbeatAt_idx" ON "AgentRun"("heartbeatAt");
CREATE INDEX "AgentRun_userMessageId_createdAt_idx" ON "AgentRun"("userMessageId", "createdAt");

ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_regeneratesFromId_fkey"
  FOREIGN KEY ("regeneratesFromId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "AgentRunEvent" (
  "id" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "type" TEXT NOT NULL,
  "data" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentRunEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AgentRunEvent_runId_sequence_key" ON "AgentRunEvent"("runId", "sequence");
CREATE INDEX "AgentRunEvent_runId_createdAt_idx" ON "AgentRunEvent"("runId", "createdAt");
ALTER TABLE "AgentRunEvent" ADD CONSTRAINT "AgentRunEvent_runId_fkey"
  FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ConversationSummary" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "throughMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConversationSummary_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ConversationSummary_conversationId_createdAt_idx" ON "ConversationSummary"("conversationId", "createdAt");
ALTER TABLE "ConversationSummary" ADD CONSTRAINT "ConversationSummary_conversationId_fkey"
  FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
