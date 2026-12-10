import * as fs from "node:fs/promises";
import * as path from "node:path";
import { db } from "@fuse/database";
import { resolveInsideRoot } from "@fuse/config";
import { readMemoryFile, writeMemoryFile } from "./files";
import { hashContent, parseMemoryMarkdown, type MemorySensitivity } from "./markdown";
import { writeMemoryFileVersioned } from "./store";

const MAX_ITEMS = 500;

export type DreamRollbackOutcome = "RESTORED" | "REMOVED" | "SKIPPED" | "FAILED";

export interface DreamRollbackItem {
  proposalId: string;
  operation: "CREATE" | "UPDATE" | "ARCHIVE";
  targetPath: string;
  outcome: DreamRollbackOutcome;
  reason?: string;
  versionId?: string;
  version?: number;
}

export interface DreamRollbackManifest {
  manifestVersion: 1;
  status: "COMPLETED" | "PARTIAL" | "FAILED";
  createdAt: string;
  summary: { restored: number; removed: number; skipped: number; failed: number };
  items: DreamRollbackItem[];
}

export interface DreamRollbackResult {
  dreamRunId: string;
  alreadyRolledBack: boolean;
  manifest: DreamRollbackManifest;
}

function toDbSensitivity(value: MemorySensitivity): "NORMAL" | "PRIVATE" | "SECRET" {
  return value.toUpperCase() as "NORMAL" | "PRIVATE" | "SECRET";
}

async function readIfExists(root: string, relativePath: string): Promise<string | null> {
  try {
    return (await readMemoryFile(root, relativePath)).content;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function markDocumentActive(root: string, relativePath: string, content: string): Promise<void> {
  const parsed = parseMemoryMarkdown(relativePath, content);
  const stat = await readMemoryFile(root, relativePath);
  await db.memoryDocument.upsert({
    where: { relativePath },
    update: {
      documentType: parsed.frontmatter.type, contentHash: parsed.hash, sizeBytes: Buffer.byteLength(content),
      mtimeMs: stat.mtimeMs, importance: parsed.frontmatter.importance,
      sensitivity: toDbSensitivity(parsed.frontmatter.sensitivity), status: "active", indexedAt: null
    },
    create: {
      relativePath, documentType: parsed.frontmatter.type, contentHash: parsed.hash, sizeBytes: Buffer.byteLength(content),
      mtimeMs: stat.mtimeMs, importance: parsed.frontmatter.importance,
      sensitivity: toDbSensitivity(parsed.frontmatter.sensitivity), status: "active", indexedAt: null
    }
  });
}

async function markDocumentArchived(relativePath: string): Promise<void> {
  const document = await db.memoryDocument.findUnique({ where: { relativePath }, select: { id: true } });
  if (!document) return;
  await db.memoryDocument.update({ where: { id: document.id }, data: { status: "archived", indexedAt: null } });
  await db.memoryChunk.deleteMany({ where: { documentId: document.id } });
}

async function removeMatchingArchivedCopy(root: string, targetPath: string, content: string): Promise<void> {
  const archivedDirectory = await resolveInsideRoot(root, "memory/archived").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!archivedDirectory) return;
  const base = path.basename(targetPath, ".md");
  const expectedHash = hashContent(content);
  const candidates = (await fs.readdir(archivedDirectory))
    .filter((name) => name === `${base}.md` || (name.startsWith(`${base}-`) && name.endsWith(".md")))
    .sort()
    .reverse();
  for (const name of candidates) {
    const relativePath = `memory/archived/${name}`;
    const archived = await readIfExists(root, relativePath);
    if (archived !== null && hashContent(archived) === expectedHash) {
      await fs.unlink(await resolveInsideRoot(root, relativePath));
      return;
    }
  }
}

async function applyRollback(
  root: string,
  dreamRunId: string,
  item: DreamRollbackItem,
  snapshotPath: string | null,
  expectedHash: string | null
): Promise<void> {
  if (item.operation === "CREATE") {
    const current = await readIfExists(root, item.targetPath);
    if (current === null) {
      item.outcome = "SKIPPED";
      item.reason = "The created file no longer exists.";
      return;
    }
    if (expectedHash !== null && hashContent(current.replace(/\r\n/g, "\n")) !== expectedHash) {
      item.outcome = "SKIPPED";
      item.reason = "The created file was edited after approval.";
      return;
    }
    const backupPath = `backups/rollback/${dreamRunId}/${item.targetPath}`;
    await writeMemoryFile(root, backupPath, current);
    await fs.unlink(await resolveInsideRoot(root, item.targetPath));
    await markDocumentArchived(item.targetPath);
    item.outcome = "REMOVED";
    item.reason = `Removed the created file; a recoverable copy was kept at ${backupPath}.`;
    return;
  }

  if (!snapshotPath) {
    item.outcome = "FAILED";
    item.reason = "No version snapshot was recorded for this approved change.";
    return;
  }
  const snapshot = await readIfExists(root, snapshotPath);
  if (snapshot === null) {
    item.outcome = "FAILED";
    item.reason = `The recorded version snapshot is missing: ${snapshotPath}.`;
    return;
  }

  if (item.operation === "UPDATE") {
    const current = await readIfExists(root, item.targetPath);
    if (current === null) {
      item.outcome = "SKIPPED";
      item.reason = "The target file no longer exists.";
      return;
    }
    if (expectedHash !== null && hashContent(current.replace(/\r\n/g, "\n")) !== expectedHash) {
      item.outcome = "SKIPPED";
      item.reason = "The file changed after the proposal was approved.";
      return;
    }
    item.outcome = "RESTORED";
    const written = await writeMemoryFileVersioned({ root, relativePath: item.targetPath, content: snapshot, actor: "user", reason: `rolled back proposal ${item.proposalId}` });
    item.version = written.version ?? undefined;
    if (written.version !== null) {
      const document = await db.memoryDocument.findUnique({ where: { relativePath: item.targetPath }, select: { id: true } });
      if (document) {
        const version = await db.memoryVersion.findUnique({
          where: { documentId_version: { documentId: document.id, version: written.version } },
          select: { id: true }
        });
        if (version) {
          await db.memoryVersion.update({ where: { id: version.id }, data: { dreamRunId } });
          item.versionId = version.id;
        }
      }
    }
    return;
  }

  const current = await readIfExists(root, item.targetPath);
  if (current !== null) {
    item.outcome = "SKIPPED";
    item.reason = "The target path already exists.";
    return;
  }
  await writeMemoryFile(root, item.targetPath, snapshot);
  await markDocumentActive(root, item.targetPath, snapshot);
  await removeMatchingArchivedCopy(root, item.targetPath, snapshot);
  item.outcome = "RESTORED";
  item.reason = "Restored the archived file to its original path.";
}

function summarize(items: DreamRollbackItem[]): DreamRollbackManifest["summary"] {
  return {
    restored: items.filter((item) => item.outcome === "RESTORED").length,
    removed: items.filter((item) => item.outcome === "REMOVED").length,
    skipped: items.filter((item) => item.outcome === "SKIPPED").length,
    failed: items.filter((item) => item.outcome === "FAILED").length
  };
}

function manifestStatus(items: DreamRollbackItem[]): DreamRollbackManifest["status"] {
  if (!items.length) return "COMPLETED";
  if (items.every((item) => item.outcome === "FAILED")) return "FAILED";
  if (items.some((item) => item.outcome === "FAILED" || item.outcome === "SKIPPED")) return "PARTIAL";
  return "COMPLETED";
}

export async function rollbackMemoryDream(root: string, dreamRunId: string): Promise<DreamRollbackResult> {
  if (!dreamRunId || dreamRunId.length > 100) throw new Error("Dream run id is invalid.");
  const run = await db.dreamRun.findUnique({ where: { id: dreamRunId }, include: { versions: { include: { document: true } } } });
  if (!run) throw new Error("Dream run was not found.");
  if (run.status === "QUEUED" || run.status === "RUNNING") throw new Error("Cannot roll back a dream run that is still active.");

  // Pending proposals must be reviewed first, even if a manifest exists.
  const pending = await db.memoryProposal.count({ where: { dreamRunId, status: "PENDING" } });
  if (pending > 0) throw new Error("Review the run's pending proposals before rolling it back.");

  const recorded = run.rollbackManifest as DreamRollbackManifest | null;
  if (recorded && recorded.items.length > 0 && recorded.status !== "FAILED") {
    return { dreamRunId, alreadyRolledBack: true, manifest: recorded };
  }

  const proposals = await db.memoryProposal.findMany({
    where: { dreamRunId, status: "APPROVED" },
    orderBy: { createdAt: "desc" },
    take: MAX_ITEMS,
    select: { id: true, operation: true, targetPath: true, proposedContent: true }
  });
  if (!proposals.length) throw new Error("This run has no approved changes to roll back.");
  const versionsByProposal = new Map<string, string>();
  for (const version of run.versions) {
    const match = /^(?:approved|archived by) proposal (.+)$/.exec(version.reason ?? "");
    if (match?.[1]) versionsByProposal.set(match[1], version.snapshotPath);
  }

  const items: DreamRollbackItem[] = [];
  for (const proposal of proposals) {
    const item: DreamRollbackItem = { proposalId: proposal.id, operation: proposal.operation, targetPath: proposal.targetPath, outcome: "SKIPPED" };
    const expectedHash = proposal.proposedContent === null ? null : hashContent(proposal.proposedContent.replace(/\r\n/g, "\n"));
    try {
      await applyRollback(root, dreamRunId, item, versionsByProposal.get(proposal.id) ?? null, expectedHash);
    } catch (error) {
      item.outcome = "FAILED";
      item.reason = error instanceof Error ? error.message : "Rollback failed for this proposal.";
    }
    items.push(item);
  }

  const manifest: DreamRollbackManifest = {
    manifestVersion: 1,
    status: manifestStatus(items),
    createdAt: new Date().toISOString(),
    summary: summarize(items),
    items
  };
  await db.dreamRun.update({ where: { id: dreamRunId }, data: { rollbackManifest: manifest as never } });
  return { dreamRunId, alreadyRolledBack: false, manifest };
}
