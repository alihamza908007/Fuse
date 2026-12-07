import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import { indexMemoryRoot, writeMemoryFile } from "../../packages/memory/src";

const content = [
  "---", "id: memory_rebuild_fixture", "type: project", "title: Rebuild fixture", "tags: []",
  "importance: 0.7", "sensitivity: normal", "status: active", "sources: []", "---", "",
  "# Rebuild fixture", "", "This Markdown file is the canonical source for the rebuild integration check."
].join("\n");

describe("memory indexing rebuild", () => {
  let root = "";
  afterAll(async () => { await db.$disconnect(); });
  afterEach(async () => {
    if (root) {
      const document = await db.memoryDocument.findUnique({ where: { relativePath: "memory/projects/rebuild.md" } });
      if (document) await db.memoryDocument.delete({ where: { id: document.id } });
    }
  });

  it("rebuilds chunks and vectors from canonical Markdown after clearing index rows", async () => {
    root = await mkdtemp(path.join(tmpdir(), "fuse-memory-rebuild-"));
    await mkdir(path.join(root, "memory", "projects"), { recursive: true });
    await writeMemoryFile(root, "memory/projects/rebuild.md", content);
    const client = { embed: async (_model: string, input: string | string[]) => ({
      embeddings: (Array.isArray(input) ? input : [input]).map(() => [1, ...Array<number>(1023).fill(0)]),
      promptTokens: null
    }) };

    const first = await indexMemoryRoot(root, { embeddingModel: "fixture-1024", client });
    expect(first.indexed).toBe(1);
    expect(first.errors).toEqual([]);
    const doc = await db.memoryDocument.findUniqueOrThrow({ where: { relativePath: "memory/projects/rebuild.md" } });
    const initialChunks = await db.memoryChunk.findMany({ where: { documentId: doc.id } });
    expect(initialChunks.length).toBeGreaterThan(0);
    const vectors = await db.$queryRaw<Array<{ hasEmbedding: boolean }>>`SELECT "embedding" IS NOT NULL AS "hasEmbedding" FROM "MemoryChunk" WHERE "documentId" = ${doc.id}`;
    expect(vectors.every((row) => row.hasEmbedding)).toBe(true);

    await db.memoryDocument.delete({ where: { id: doc.id } });
    const rebuilt = await indexMemoryRoot(root, { embeddingModel: "fixture-1024", client });
    expect(rebuilt.indexed).toBe(1);
    const rebuiltDoc = await db.memoryDocument.findUniqueOrThrow({ where: { relativePath: "memory/projects/rebuild.md" } });
    expect(await db.memoryChunk.count({ where: { documentId: rebuiltDoc.id } })).toBe(initialChunks.length);
    expect(await readFile(path.join(root, "index", "metadata.json"), "utf8")).toContain("fixture-1024");
  });
});
