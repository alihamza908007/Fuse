-- AlterTable
ALTER TABLE "ProactivityReminder" ADD COLUMN "title" TEXT NOT NULL DEFAULT 'Reminder';
ALTER TABLE "ProactivityReminder" ADD COLUMN "message" TEXT;
