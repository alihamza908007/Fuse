import { describe, expect, it } from "vitest";
import {
  rankRetrievalCandidates,
  selectRetrievalCitations,
  type RetrievalCandidate
} from "../../packages/memory/src";

function candidate(id: string, path: string, content: string, overrides: Partial<RetrievalCandidate> = {}): RetrievalCandidate {
  return {
    chunkId: id,
    relativePath: path,
    headingPath: ["Section"],
    startLine: 1,
    endLine: 4,
    content,
    importance: 0.5,
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides
  };
}

describe("memory retrieval evaluation", () => {
  it("ranks labelled relevant chunks with precision@3 of 1.0", () => {
    const relevant = [
      candidate("chunk-a", "memory/projects/alpha.md", "Alpha deployment uses the release checklist.", { importance: 0.9 }),
      candidate("chunk-b", "memory/decisions/beta.md", "The release checklist requires rollback steps.", { importance: 0.8 }),
      candidate("chunk-c", "memory/preferences/release.md", "Release notes are written after verification.", { importance: 0.7 })
    ];
    const irrelevant = [
      candidate("chunk-d", "knowledge/topics/gardening.md", "Tomatoes need full sun.", { importance: 0.2 }),
      candidate("chunk-e", "knowledge/topics/travel.md", "Trains leave from platform four.", { importance: 0.1 }),
      candidate("chunk-f", "memory/projects/unrelated.md", "Office chairs were replaced.", { importance: 0.3 })
    ];
    const kw = [...relevant, ...irrelevant];
    const semantic = [relevant[0]!, irrelevant[0]!, relevant[1]!, relevant[2]!, irrelevant[1]!, irrelevant[2]!];
    const now = Date.parse("2026-12-24T00:00:00.000Z");
    const ranked = rankRetrievalCandidates(kw, semantic, now);
    const top3 = ranked.slice(0, 3).map(({ candidate: item }) => item.chunkId);
    const expectedRelevant = new Set(["chunk-a", "chunk-b", "chunk-c"]);
    const hits = top3.filter((id) => expectedRelevant.has(id)).length;
    expect(hits / top3.length).toBe(1);
    expect(new Set(top3)).toEqual(expectedRelevant);
    expect(ranked.map(({ score }) => score)).toEqual([...ranked.map(({ score }) => score)].sort((a, b) => b - a));
  });

  it("selects citations with exact path, line range, and heading metadata", () => {
    const first = candidate("chunk-a", "memory/projects/alpha.md", "Alpha deployment uses the release checklist.", {
      startLine: 12,
      endLine: 18,
      headingPath: ["Alpha", "Deployment"]
    });
    const ranked = rankRetrievalCandidates([first], [], Date.parse("2026-12-24T00:00:00.000Z"));
    const citations = selectRetrievalCitations(ranked, { limit: 5, tokenBudget: 500 });
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      path: "memory/projects/alpha.md",
      startLine: 12,
      endLine: 18,
      headingPath: ["Alpha", "Deployment"],
      content: first.content
    });
  });

  it("respects the citation limit and token budget", () => {
    const candidates = Array.from({ length: 10 }, (_, index) =>
      candidate(`chunk-${index}`, `memory/projects/file-${index}.md`, "x".repeat(400), {
        startLine: index + 1,
        endLine: index + 2,
        importance: 0.5
      })
    );
    const ranked = rankRetrievalCandidates(candidates, [], Date.parse("2026-12-24T00:00:00.000Z"));
    const budgeted = selectRetrievalCitations(ranked, { limit: 8, tokenBudget: 250 });
    expect(budgeted).toHaveLength(2);
    const used = budgeted.reduce((total, citation) => total + Math.ceil(citation.content.length / 4), 0);
    expect(used).toBeLessThanOrEqual(250);
    expect(new Set(budgeted.map((citation) => citation.path)).size).toBe(2);

    const limited = selectRetrievalCitations(ranked, { limit: 3, tokenBudget: 5_000 });
    expect(limited).toHaveLength(3);
  });
});
