import { describe, expect, it } from "vitest";
import {
  buildModelWarnings,
  classifyMemoryPressure,
  sortInstalledModels
} from "../../apps/web/src/lib/model-health";
import {
  rankRetrievalCandidates,
  selectRetrievalCitations,
  type RetrievalCandidate
} from "../../packages/memory/src";

const GIB = 1024 ** 3;
const TOTAL_48GB = 48 * GIB;

function candidate(index: number): RetrievalCandidate {
  return {
    chunkId: `chunk-${index}`,
    relativePath: `memory/projects/file-${index}.md`,
    headingPath: ["Project", `Section ${index}`],
    startLine: index * 10 + 1,
    endLine: index * 10 + 8,
    content: `Candidate ${index}: `.padEnd(400, "x"),
    importance: (index % 10) / 10,
    updatedAt: new Date(Date.parse("2026-12-01T00:00:00.000Z") + index * 60_000)
  };
}

describe("memory pressure and latency evaluation", () => {
  it("classifies representative 48 GB model assignments", () => {
    expect(classifyMemoryPressure(0, TOTAL_48GB)).toBe("low");
    expect(classifyMemoryPressure(10 * GIB, TOTAL_48GB)).toBe("low");
    expect(classifyMemoryPressure(24 * GIB, TOTAL_48GB)).toBe("elevated");
    expect(classifyMemoryPressure(34 * GIB, TOTAL_48GB)).toBe("high");
    expect(classifyMemoryPressure(Number.NaN, TOTAL_48GB)).toBe("low");
    expect(classifyMemoryPressure(10 * GIB, 0)).toBe("low");
  });

  it("builds warnings for multiple large models and high pressure", () => {
    const large = (name: string) => ({ name, parameterSize: "14B", sizeBytes: 9 * GIB });
    const multiple = buildModelWarnings(
      [large("llama-a"), large("llama-b"), large("llama-c")],
      "low"
    );
    expect(multiple).toEqual([
      "Multiple large models are loaded (llama-a, llama-b, llama-c). Unload unused models to reduce memory pressure."
    ]);
    const high = buildModelWarnings([{ name: "small", parameterSize: "3B", sizeBytes: 2 * GIB }], "high");
    expect(high).toContain("High memory pressure detected. Unload unused models or reduce worker concurrency.");
    expect(buildModelWarnings([large("llama-a"), large("llama-b")], "elevated")).toEqual([]);
  });

  it("sorts tool-capable installed models first, then alphabetically", () => {
    const models = [
      { name: "z-model", capabilities: ["completion"] },
      { name: "b-tools", capabilities: ["tools", "completion"] },
      { name: "a-model", capabilities: ["completion"] },
      { name: "a-tools", capabilities: ["completion", "tools"] }
    ];
    const sorted = sortInstalledModels(models).map((model) => model.name);
    expect(sorted).toEqual(["a-tools", "b-tools", "a-model", "z-model"]);
    expect(models.map((model) => model.name)).toEqual(["z-model", "b-tools", "a-model", "a-tools"]);
  });

  it("ranks 500 candidates within the latency bound and respects the citation budget", () => {
    const keyword = Array.from({ length: 500 }, (_, index) => candidate(index));
    const semantic = Array.from({ length: 500 }, (_, index) => candidate(499 - index));
    const started = performance.now();
    const ranked = rankRetrievalCandidates(keyword, semantic, Date.parse("2026-12-24T00:00:00.000Z"));
    const elapsed = performance.now() - started;
    expect(ranked).toHaveLength(500);
    expect(elapsed).toBeLessThan(1_000);
    expect(ranked.every((item, index) => index === 0 || ranked[index - 1]!.score >= item.score)).toBe(true);

    const citations = selectRetrievalCitations(ranked, { limit: 8, tokenBudget: 1_000 });
    const used = citations.reduce((total, citation) => total + Math.ceil(citation.content.length / 4), 0);
    expect(used).toBeLessThanOrEqual(1_000);
    expect(citations.length).toBeLessThanOrEqual(8);
    for (const citation of citations) {
      const index = Number(citation.path.split("-").at(-1)?.replace(".md", ""));
      expect(citation.startLine).toBe(index * 10 + 1);
      expect(citation.endLine).toBe(index * 10 + 8);
      expect(citation.content.startsWith(`Candidate ${index}: `)).toBe(true);
    }
  });
});
