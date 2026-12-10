import { db } from "@fuse/database";
import { readMemoryFile, writeMemoryFile } from "./files";

export const STANDING_INSTRUCTIONS_PATH = "instructions/standing-instructions.md";

export async function readStandingInstructions(root: string): Promise<string | null> {
  try {
    const { content } = await readMemoryFile(root, STANDING_INSTRUCTIONS_PATH);
    return content;
  } catch {
    return null;
  }
}

export async function writeStandingInstructions(root: string, content: string): Promise<void> {
  await writeMemoryFile(root, STANDING_INSTRUCTIONS_PATH, content);
}

/** Mirrors the canonical standing-instructions file into the database. */
export async function mirrorStandingInstructions(root: string): Promise<void> {
  const content = await readStandingInstructions(root);
  if (content === null) return;
  await db.standingInstruction.upsert({
    where: { path: STANDING_INSTRUCTIONS_PATH },
    update: { content, updatedAt: new Date() },
    create: { path: STANDING_INSTRUCTIONS_PATH, content }
  });
}
