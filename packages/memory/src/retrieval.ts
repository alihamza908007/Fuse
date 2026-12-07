import { db, Prisma } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";
import { EMBEDDING_DIMENSIONS } from "./indexer";

interface CandidateRow {
  chunkId: string;
  relativePath: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  content: string;
  importance: number;
  updatedAt: Date;
  rank: number;
}

export interface MemoryCitation {
  path: string;
  startLine: number;
  endLine: number;
  headingPath: string[];
  content: string;
  score: number;
}

export async function searchMemory(query: string, options: { limit?: number; tokenBudget?: number; runId?: string } = {}): Promise<MemoryCitation[]> {
  const normalized = query.trim();
  if (!normalized) return [];
  const env = loadEnv();
  const role = await db.modelRole.findUnique({ where: { role: "EMBEDDING" } });
  if (!role?.enabled || !role.modelName) throw new Error("Assign an embedding model before searching indexed memory.");
  const client = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: 60_000 });
  const result = await client.embed(role.modelName, normalized);
  const vector = result.embeddings[0];
  if (!vector || vector.length !== EMBEDDING_DIMENSIONS) throw new Error(`Embedding model must return ${EMBEDDING_DIMENSIONS}-dimensional vectors.`);
  const vectorLiteral = `[${vector.join(",")}]`;
  const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
  const keyword = await db.$queryRaw<CandidateRow[]>(Prisma.sql`
    SELECT c."id" AS "chunkId", d."relativePath", c."headingPath", c."startLine", c."endLine", c."content",
           d."importance", d."updatedAt",
           ts_rank_cd(c."search_vector", websearch_to_tsquery('simple', ${normalized})) AS "rank"
    FROM "MemoryChunk" c JOIN "MemoryDocument" d ON d."id" = c."documentId"
    WHERE d."status" = 'active' AND d."sensitivity" <> 'SECRET'
      AND c."search_vector" @@ websearch_to_tsquery('simple', ${normalized})
    ORDER BY "rank" DESC LIMIT ${limit}
  `);
  const semantic = await db.$queryRaw<CandidateRow[]>(Prisma.sql`
    SELECT c."id" AS "chunkId", d."relativePath", c."headingPath", c."startLine", c."endLine", c."content",
           d."importance", d."updatedAt",
           (1 - (c."embedding" <=> ${vectorLiteral}::vector)) AS "rank"
    FROM "MemoryChunk" c JOIN "MemoryDocument" d ON d."id" = c."documentId"
    WHERE d."status" = 'active' AND d."sensitivity" <> 'SECRET' AND c."embedding" IS NOT NULL
    ORDER BY c."embedding" <=> ${vectorLiteral}::vector ASC LIMIT ${limit}
  `);

  const fused = new Map<string, { row: CandidateRow; score: number }>();
  for (const [rows, weight] of [[keyword, 1], [semantic, 1]] as const) {
    rows.forEach((row, index) => {
      const previous = fused.get(row.chunkId);
      const score = (previous?.score ?? 0) + weight / (60 + index + 1);
      fused.set(row.chunkId, { row: previous?.row ?? row, score });
    });
  }
  const now = Date.now();
  const ranked = [...fused.values()].map(({ row, score }) => {
    const ageDays = Math.max(0, (now - row.updatedAt.getTime()) / 86_400_000);
    const recency = 1 / (1 + ageDays / 30);
    const boosts = 1 + 0.12 * Math.max(0, Math.min(1, row.importance)) + 0.08 * recency;
    return { row, score: score * boosts };
  }).sort((a, b) => b.score - a.score);

  const tokenBudget = Math.max(100, options.tokenBudget ?? 1_200);
  let usedTokens = 0;
  const citations: MemoryCitation[] = [];
  for (const item of ranked) {
    const cost = Math.ceil(item.row.content.length / 4);
    if (usedTokens + cost > tokenBudget) continue;
    usedTokens += cost;
    citations.push({ path: item.row.relativePath, startLine: item.row.startLine, endLine: item.row.endLine, headingPath: item.row.headingPath, content: item.row.content, score: item.score });
    if (citations.length >= (options.limit ?? 8)) break;
  }
  await db.memoryRetrievalLog.create({ data: {
    query: normalized,
    candidates: ranked.slice(0, limit).map(({ row, score }) => ({ path: row.relativePath, startLine: row.startLine, endLine: row.endLine, score })),
    selected: citations.map(({ path, startLine, endLine, score }) => ({ path, startLine, endLine, score })),
    runId: options.runId
  } });
  return citations;
}
