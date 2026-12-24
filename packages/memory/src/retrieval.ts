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

export interface RetrievalCandidate {
  chunkId: string;
  relativePath: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  content: string;
  importance: number;
  updatedAt: Date;
}

export interface RankedRetrievalCandidate {
  candidate: RetrievalCandidate;
  score: number;
}

export interface MemoryCitation {
  path: string;
  startLine: number;
  endLine: number;
  headingPath: string[];
  content: string;
  score: number;
}

export function rankRetrievalCandidates(
  keyword: RetrievalCandidate[],
  semantic: RetrievalCandidate[],
  now: number = Date.now()
): RankedRetrievalCandidate[] {
  const fused = new Map<string, { candidate: RetrievalCandidate; score: number }>();
  for (const [candidates, weight] of [[keyword, 1], [semantic, 1]] as const) {
    candidates.forEach((candidate, index) => {
      const previous = fused.get(candidate.chunkId);
      const score = (previous?.score ?? 0) + weight / (60 + index + 1);
      fused.set(candidate.chunkId, { candidate: previous?.candidate ?? candidate, score });
    });
  }
  return [...fused.values()]
    .map(({ candidate, score }) => {
      const ageDays = Math.max(0, (now - candidate.updatedAt.getTime()) / 86_400_000);
      const recency = 1 / (1 + ageDays / 30);
      const boosts = 1 + 0.12 * Math.max(0, Math.min(1, candidate.importance)) + 0.08 * recency;
      return { candidate, score: score * boosts };
    })
    .sort((a, b) => b.score - a.score);
}

export function selectRetrievalCitations(
  ranked: RankedRetrievalCandidate[],
  options: { limit?: number; tokenBudget?: number } = {}
): MemoryCitation[] {
  const tokenBudget = Math.max(100, options.tokenBudget ?? 1_200);
  const limit = options.limit ?? 8;
  let usedTokens = 0;
  const citations: MemoryCitation[] = [];
  for (const item of ranked) {
    const cost = Math.ceil(item.candidate.content.length / 4);
    if (usedTokens + cost > tokenBudget) continue;
    usedTokens += cost;
    citations.push({
      path: item.candidate.relativePath,
      startLine: item.candidate.startLine,
      endLine: item.candidate.endLine,
      headingPath: item.candidate.headingPath,
      content: item.candidate.content,
      score: item.score
    });
    if (citations.length >= limit) break;
  }
  return citations;
}

function toCandidate(row: CandidateRow): RetrievalCandidate {
  return {
    chunkId: row.chunkId,
    relativePath: row.relativePath,
    headingPath: row.headingPath,
    startLine: row.startLine,
    endLine: row.endLine,
    content: row.content,
    importance: row.importance,
    updatedAt: row.updatedAt
  };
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

  const ranked = rankRetrievalCandidates(keyword.map(toCandidate), semantic.map(toCandidate));
  const citations = selectRetrievalCitations(ranked, { limit: options.limit, tokenBudget: options.tokenBudget });
  await db.memoryRetrievalLog.create({ data: {
    query: normalized,
    candidates: ranked.slice(0, limit).map(({ candidate, score }) => ({ path: candidate.relativePath, startLine: candidate.startLine, endLine: candidate.endLine, score })),
    selected: citations.map(({ path, startLine, endLine, score }) => ({ path, startLine, endLine, score })),
    runId: options.runId
  } });
  return citations;
}
