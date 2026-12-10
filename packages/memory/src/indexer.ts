import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { db, Prisma } from "@fuse/database";
import { OllamaClient } from "@fuse/ollama";
import { loadEnv, resolveInsideRoot } from "@fuse/config";
import { listMemoryFiles, readMemoryFile, writeMemoryFile } from "./files";
import { chunkMarkdown, hashContent, parseMemoryMarkdown, type MemoryChunk } from "./markdown";

export const EMBEDDING_DIMENSIONS = 1024;
const CHUNK_BATCH_SIZE = 32;
const EXCLUDED_PREFIXES = ["memory/archived/", "memory/proposed/", "skills/imported/", "backups/"];

export interface IndexResult {
  indexed: number;
  skipped: number;
  missing: number;
  errors: Array<{ path: string; message: string }>;
  model: string;
  dimension: number;
}

function isIndexable(relativePath: string): boolean {
  return relativePath.toLowerCase().endsWith(".md") && !EXCLUDED_PREFIXES.some((prefix) => relativePath.startsWith(prefix));
}

function sensitivityValue(value: "normal" | "private" | "secret"): "NORMAL" | "PRIVATE" | "SECRET" {
  return value.toUpperCase() as "NORMAL" | "PRIVATE" | "SECRET";
}

async function embedChunks(client: Pick<OllamaClient, "embed">, modelName: string, chunks: MemoryChunk[]): Promise<number[][]> {
  const embeddings: number[][] = [];
  for (let index = 0; index < chunks.length; index += CHUNK_BATCH_SIZE) {
    const batch = chunks.slice(index, index + CHUNK_BATCH_SIZE);
    const result = await client.embed(modelName, batch.map((chunk) => chunk.content));
    if (result.embeddings.length !== batch.length || result.embeddings.some((vector) => vector.length !== EMBEDDING_DIMENSIONS)) {
      throw new Error(`Embedding model returned an incompatible vector; expected ${EMBEDDING_DIMENSIONS} dimensions.`);
    }
    embeddings.push(...result.embeddings);
  }
  return embeddings;
}

async function indexOne(input: {
  relativePath: string;
  content: string;
  size: number;
  mtimeMs: number;
  modelName: string;
  client: Pick<OllamaClient, "embed">;
}): Promise<"indexed" | "skipped"> {
  const parsed = parseMemoryMarkdown(input.relativePath, input.content);
  const dbSensitivity = sensitivityValue(parsed.frontmatter.sensitivity);
  const chunks = dbSensitivity === "SECRET" ? [] : chunkMarkdown(parsed.body, 1_600, parsed.bodyStartLine - 1);
  const known = await db.memoryDocument.findUnique({ where: { relativePath: input.relativePath }, select: { contentHash: true, embeddingModel: true, sensitivity: true, status: true } });
  if (known?.contentHash === parsed.hash && known.embeddingModel === input.modelName && known.sensitivity === dbSensitivity && known.status === "active") return "skipped";
  const vectors = chunks.length ? await embedChunks(input.client, input.modelName, chunks) : [];

  await db.$transaction(async (tx) => {
    const document = await tx.memoryDocument.upsert({
      where: { relativePath: input.relativePath },
      update: {
        documentType: parsed.frontmatter.type,
        contentHash: parsed.hash,
        sizeBytes: input.size,
        mtimeMs: input.mtimeMs,
        importance: parsed.frontmatter.importance,
        sensitivity: dbSensitivity,
        status: "active",
        embeddingModel: input.modelName,
        indexedAt: new Date()
      },
      create: {
        relativePath: input.relativePath,
        documentType: parsed.frontmatter.type,
        contentHash: parsed.hash,
        sizeBytes: input.size,
        mtimeMs: input.mtimeMs,
        importance: parsed.frontmatter.importance,
        sensitivity: dbSensitivity,
        status: "active",
        embeddingModel: input.modelName,
        indexedAt: new Date()
      }
    });
    await tx.memoryChunk.deleteMany({ where: { documentId: document.id } });
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index]!;
      const embedding = vectors[index]!;
      const id = randomUUID();
      await tx.memoryChunk.create({ data: {
        id,
        documentId: document.id,
        ordinal: chunk.ordinal,
        headingPath: chunk.headingPath,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        content: chunk.content
      } });
      const vectorLiteral = `[${embedding.join(",")}]`;
      await tx.$executeRaw(Prisma.sql`UPDATE "MemoryChunk" SET "embedding" = ${vectorLiteral}::vector WHERE "id" = ${id}`);
    }
  });
  return "indexed";
}

export async function indexMemoryRoot(rootInput?: string, options: { embeddingModel?: string; client?: Pick<OllamaClient, "embed"> } = {}): Promise<IndexResult> {
  const env = loadEnv();
  const root = rootInput ?? env.FUSE_MEMORY_DIR;
  const role = options.embeddingModel ? null : await db.modelRole.findUnique({ where: { role: "EMBEDDING" } });
  const modelName = options.embeddingModel ?? role?.modelName;
  if (!modelName || (!options.embeddingModel && !role?.enabled)) throw new Error("Assign an installed embedding model in Setup before indexing memory.");
  const client = options.client ?? new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: 120_000 });
  const files = (await listMemoryFiles(root)).filter((file) => isIndexable(file.path));
  const errors: IndexResult["errors"] = [];
  let indexed = 0;
  let skipped = 0;

  for (const file of files) {
    try {
      const { content } = await readMemoryFile(root, file.path);
      if (await indexOne({ relativePath: file.path, size: file.size, mtimeMs: file.mtimeMs, content, modelName, client }) === "indexed") indexed += 1;
      else skipped += 1;
    } catch (error) {
      errors.push({ path: file.path, message: error instanceof Error ? error.message : "Indexing failed." });
    }
  }

  const present = new Set(files.map((file) => file.path));
  const previous = await db.memoryDocument.findMany({ where: { status: { in: ["active", "dirty"] } }, select: { id: true, relativePath: true } });
  const missingDocs = previous.filter((document) => !present.has(document.relativePath));
  for (const document of missingDocs) {
    await db.memoryDocument.update({ where: { id: document.id }, data: { status: "missing", indexedAt: null } });
    await db.memoryChunk.deleteMany({ where: { documentId: document.id } });
  }

  const manifestFiles: Record<string, { hash: string; size: number; mtimeMs: number }> = {};
  for (const file of files) {
    const current = await readMemoryFile(root, file.path);
    manifestFiles[file.path] = { hash: hashContent(current.content), size: file.size, mtimeMs: file.mtimeMs };
  }
  const manifest = {
    schemaVersion: 1,
    files: manifestFiles,
    embeddingModel: modelName,
    embeddingDimension: EMBEDDING_DIMENSIONS,
    lastReconciledAt: new Date().toISOString(),
    issueCount: errors.length
  };
  const manifestPath = await resolveInsideRoot(root, "index/metadata.json");
  await writeMemoryFile(root, path.relative(await resolveInsideRoot(root, ""), manifestPath), `${JSON.stringify(manifest, null, 2)}\n`);
  return { indexed, skipped, missing: missingDocs.length, errors, model: modelName, dimension: EMBEDDING_DIMENSIONS };
}
