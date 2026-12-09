import { describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: {
    modelRole: {
      findUnique: vi.fn(async ({ where }: { where: { role: string } }) =>
        where.role === "FAST" ? { role: "FAST", enabled: true, modelName: "fake-fast" } : null
      )
    }
  }
}));

import type { OllamaClient } from "@fuse/ollama";
import { planTask } from "./planner";

function fakeClient(chat: ReturnType<typeof vi.fn>): OllamaClient {
  return { chat } as unknown as OllamaClient;
}

describe("planTask", () => {
  it("uses the planner JSON", async () => {
    const client = fakeClient(
      vi.fn().mockResolvedValue({
        content: JSON.stringify({ goal: "g", steps: [{ title: "one", instruction: "do one" }] }),
        promptTokens: 1,
        completionTokens: 1
      })
    );
    expect(await planTask({ instruction: "do it", client })).toEqual([{ title: "one", instruction: "do one" }]);
  });

  it("falls back to one step on malformed JSON", async () => {
    const client = fakeClient(vi.fn().mockResolvedValue({ content: "not json", promptTokens: 1, completionTokens: 1 }));
    expect(await planTask({ instruction: "do it", client })).toEqual([{ title: "Do the task", instruction: "do it" }]);
  });

  it("caps at seven steps", async () => {
    const steps = Array.from({ length: 8 }, (_, index) => ({ title: `s${index}`, instruction: `i${index}` }));
    const client = fakeClient(vi.fn().mockResolvedValue({ content: JSON.stringify({ goal: "g", steps }), promptTokens: 1, completionTokens: 1 }));
    expect((await planTask({ instruction: "do it", client })).length).toBe(1);
  });

  it("falls back when the provider call throws", async () => {
    const client = fakeClient(vi.fn().mockRejectedValue(new Error("offline")));
    expect(await planTask({ instruction: "do it", client })).toEqual([{ title: "Do the task", instruction: "do it" }]);
  });
});
