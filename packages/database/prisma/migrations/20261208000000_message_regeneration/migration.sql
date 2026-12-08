-- Correct the agent runtime migration: the earlier DROP CONSTRAINT did not
-- remove the unique index, which blocks multiple runs per user message
-- (needed for regeneration). Also add the missing Message regeneration column.

DROP INDEX IF EXISTS "AgentRun_userMessageId_key";

ALTER TABLE "Message" ADD COLUMN "regeneratesMessageId" TEXT;

CREATE INDEX "Message_regeneratesMessageId_idx" ON "Message"("regeneratesMessageId");

ALTER TABLE "Message" ADD CONSTRAINT "Message_regeneratesMessageId_fkey"
  FOREIGN KEY ("regeneratesMessageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;
