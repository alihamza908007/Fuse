import * as path from "node:path";
import { readFile, rename } from "node:fs/promises";
import { db, Prisma } from "@fuse/database";
import { resolveInsideRoot } from "@fuse/config";
import { readMemoryFile, writeMemoryFile } from "./files";
import { hashContent, parseMemoryMarkdown } from "./markdown";

export interface MemoryProposalInput {
  operation: "CREATE" | "UPDATE" | "ARCHIVE";
  targetPath: string;
  proposedContent?: string;
  rationale: string;
  evidence: unknown;
  confidence: number;
  importance?: number;
  sensitivity?: "NORMAL" | "PRIVATE" | "SECRET";
  sourceRunId?: string;
  dreamRunId?: string;
}

function validateRelativePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || path.posix.isAbsolute(normalized) || normalized.split("/").some((segment) => segment === ".." || segment === "")) {
    throw new Error("Memory paths must be non-empty paths inside the memory directory.");
  }
  return normalized;
}

function toDbSensitivity(value: "normal" | "private" | "secret"): "NORMAL" | "PRIVATE" | "SECRET" {
  return value.toUpperCase() as "NORMAL" | "PRIVATE" | "SECRET";
}

export async function writeMemoryFileVersioned(input: {
  root: string;
  relativePath: string;
  content: string;
  actor?: string;
  reason?: string;
}): Promise<{ path: string; bytes: number; version: number | null; previousHash: string | null }> {
  const relativePath = validateRelativePath(input.relativePath);
  const target = await resolveInsideRoot(input.root, relativePath);
  const next = parseMemoryMarkdown(relativePath, input.content);
  let previousContent: string | null = null;
  try { previousContent = await readFile(target, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (previousContent === input.content) return { path: relativePath, bytes: Buffer.byteLength(input.content), version: null, previousHash: null };

  let version: number | null = null;
  let previousHash: string | null = null;
  if (previousContent !== null) {
    const old = parseMemoryMarkdown(relativePath, previousContent);
    previousHash = old.hash;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const snapshotPath = `backups/versions/${relativePath}/${stamp}-${old.hash.slice(0, 12)}.md`;
    await writeMemoryFile(input.root, snapshotPath, previousContent);
    const stat = await readMemoryFile(input.root, relativePath);
    const document = await db.memoryDocument.upsert({
      where: { relativePath },
      update: { documentType: old.frontmatter.type, contentHash: next.hash, sizeBytes: Buffer.byteLength(input.content), mtimeMs: stat.mtimeMs, importance: old.frontmatter.importance, sensitivity: toDbSensitivity(old.frontmatter.sensitivity), status: "dirty" },
      create: { relativePath, documentType: old.frontmatter.type, contentHash: next.hash, sizeBytes: Buffer.byteLength(input.content), mtimeMs: stat.mtimeMs, importance: old.frontmatter.importance, sensitivity: toDbSensitivity(old.frontmatter.sensitivity), status: "dirty" }
    });
    const last = await db.memoryVersion.aggregate({ where: { documentId: document.id }, _max: { version: true } });
    version = (last._max.version ?? 0) + 1;
    await db.memoryVersion.create({ data: { documentId: document.id, version, contentHash: old.hash, snapshotPath, actor: input.actor ?? "user", reason: input.reason ?? "memory file updated" } });
  } else {
    await db.memoryDocument.upsert({
      where: { relativePath },
      update: { documentType: next.frontmatter.type, contentHash: next.hash, sizeBytes: Buffer.byteLength(input.content), importance: next.frontmatter.importance, sensitivity: toDbSensitivity(next.frontmatter.sensitivity), status: "dirty" },
      create: { relativePath, documentType: next.frontmatter.type, contentHash: next.hash, sizeBytes: Buffer.byteLength(input.content), mtimeMs: Date.now(), importance: next.frontmatter.importance, sensitivity: toDbSensitivity(next.frontmatter.sensitivity), status: "dirty" }
    });
  }
  const written = await writeMemoryFile(input.root, relativePath, input.content);
  const stat = await readMemoryFile(input.root, relativePath);
  await db.memoryDocument.update({ where: { relativePath }, data: { mtimeMs: stat.mtimeMs, sizeBytes: written.bytes } });
  return { ...written, version, previousHash };
}

export async function restoreMemoryVersion(root: string, relativePathInput: string, versionId: string): Promise<void> {
  const relativePath = validateRelativePath(relativePathInput);
  const version = await db.memoryVersion.findUnique({ where: { id: versionId }, include: { document: true } });
  if (!version || version.document.relativePath !== relativePath) throw new Error("Memory version was not found for this file.");
  const snapshot = await readMemoryFile(root, version.snapshotPath);
  await writeMemoryFileVersioned({ root, relativePath, content: snapshot.content, actor: "user", reason: `restored memory version ${version.version}` });
}

export async function createMemoryProposal(input: MemoryProposalInput) {
  const targetPath = validateRelativePath(input.targetPath);
  if (input.operation !== "ARCHIVE") {
    if (!input.proposedContent) throw new Error("A proposed Markdown file is required for create or update proposals.");
    parseMemoryMarkdown(targetPath, input.proposedContent);
  }
  const prior = await db.memoryProposal.findFirst({ where: { targetPath, operation: input.operation, status: "PENDING" }, orderBy: { createdAt: "desc" } });
  if (prior?.proposedContent === (input.proposedContent ?? null)) return prior;
  const proposal = await db.memoryProposal.create({ data: {
    operation: input.operation,
    targetPath,
    proposedContent: input.proposedContent,
    rationale: input.rationale,
    evidence: input.evidence as Prisma.InputJsonValue,
    confidence: Math.max(0, Math.min(1, input.confidence)),
    importance: Math.max(0, Math.min(1, input.importance ?? 0.5)),
    sensitivity: input.sensitivity ?? "NORMAL",
    sourceRunId: input.sourceRunId,
    dreamRunId: input.dreamRunId
  } });
  if (prior && prior.proposedContent !== proposal.proposedContent) {
    await db.memoryConflict.create({ data: {
      topic: targetPath,
      paths: [targetPath],
      statements: [
        { proposalId: prior.id, content: prior.proposedContent, rationale: prior.rationale },
        { proposalId: proposal.id, content: proposal.proposedContent, rationale: proposal.rationale }
      ] as never,
      dreamRunId: input.dreamRunId
    } });
  }
  return proposal;
}

export async function reviewMemoryProposal(root: string, proposalId: string, action: "approve" | "reject") {
  const proposal = await db.memoryProposal.findUnique({ where: { id: proposalId } });
  if (!proposal || proposal.status !== "PENDING") throw new Error("Pending memory proposal was not found.");
  if (action === "approve") {
    if (proposal.operation === "ARCHIVE") {
      const sourcePath = await resolveInsideRoot(root, proposal.targetPath);
      const source = await readMemoryFile(root, proposal.targetPath);
      const parsed = parseMemoryMarkdown(proposal.targetPath, source.content);
      const existingDocument = await db.memoryDocument.upsert({
        where: { relativePath: proposal.targetPath },
        update: { documentType: parsed.frontmatter.type, contentHash: parsed.hash, sizeBytes: Buffer.byteLength(source.content), mtimeMs: source.mtimeMs, importance: parsed.frontmatter.importance, sensitivity: toDbSensitivity(parsed.frontmatter.sensitivity), status: "active" },
        create: { relativePath: proposal.targetPath, documentType: parsed.frontmatter.type, contentHash: parsed.hash, sizeBytes: Buffer.byteLength(source.content), mtimeMs: source.mtimeMs, importance: parsed.frontmatter.importance, sensitivity: toDbSensitivity(parsed.frontmatter.sensitivity), status: "active" }
      });
      const last = await db.memoryVersion.aggregate({ where: { documentId: existingDocument.id }, _max: { version: true } });
      const snapshotPath = `backups/versions/${proposal.targetPath}/${new Date().toISOString().replace(/[:.]/g, "-")}-${parsed.hash.slice(0, 12)}.md`;
      await writeMemoryFile(root, snapshotPath, source.content);
      await db.memoryVersion.create({ data: { documentId: existingDocument.id, version: (last._max.version ?? 0) + 1, contentHash: parsed.hash, snapshotPath, actor: "user", reason: `archived by proposal ${proposal.id}`, dreamRunId: proposal.dreamRunId } });
      const destination = `memory/archived/${path.basename(proposal.targetPath, ".md")}-${Date.now()}.md`;
      await writeMemoryFile(root, destination, source.content);
      await rename(sourcePath, await resolveInsideRoot(root, destination));
      await db.memoryDocument.updateMany({ where: { relativePath: proposal.targetPath }, data: { status: "archived", indexedAt: null } });
      const doc = await db.memoryDocument.findUnique({ where: { relativePath: proposal.targetPath }, select: { id: true } });
      if (doc) await db.memoryChunk.deleteMany({ where: { documentId: doc.id } });
    } else {
      const exists = await readMemoryFile(root, proposal.targetPath).then(() => true).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      });
      if (proposal.operation === "CREATE" && exists) throw new Error("Cannot approve this create proposal because the target file already exists.");
      if (proposal.operation === "UPDATE" && !exists) throw new Error("Cannot approve this update proposal because the target file is missing.");
      const written = await writeMemoryFileVersioned({ root, relativePath: proposal.targetPath, content: proposal.proposedContent ?? "", actor: "user", reason: `approved proposal ${proposal.id}` });
      if (proposal.dreamRunId && written.version !== null) {
        const document = await db.memoryDocument.findUnique({ where: { relativePath: proposal.targetPath }, select: { id: true } });
        if (document) {
          await db.memoryVersion.update({
            where: { documentId_version: { documentId: document.id, version: written.version } },
            data: { dreamRunId: proposal.dreamRunId }
          });
        }
      }
    }
  }
  return db.memoryProposal.update({ where: { id: proposalId }, data: { status: action === "approve" ? "APPROVED" : "REJECTED", reviewedAt: new Date() } });
}
