import { z } from "zod";

export const GROUP_NAME_MAX_LENGTH = 60;

export const conversationGroupNameSchema = z.string().trim().min(1).max(GROUP_NAME_MAX_LENGTH);

export function prismaErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}
