-- The extension migration created SkillUsage and McpTool without their relational
-- constraints. Remove any orphaned rows (the relations were never enforced) and
-- add the cascading foreign keys the Prisma schema declares.

DELETE FROM "SkillUsage" WHERE "skillId" NOT IN (SELECT "id" FROM "Skill");
DELETE FROM "McpTool" WHERE "serverId" NOT IN (SELECT "id" FROM "McpServer");

ALTER TABLE "SkillUsage"
  ADD CONSTRAINT "SkillUsage_skillId_fkey"
  FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "McpTool"
  ADD CONSTRAINT "McpTool_serverId_fkey"
  FOREIGN KEY ("serverId") REFERENCES "McpServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
