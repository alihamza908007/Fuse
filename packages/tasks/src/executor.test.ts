import { describe, expect, it } from "vitest";
import { buildStepPrompt } from "./executor";

describe("buildStepPrompt", () => {
  it("includes the goal, step, and prior outputs", () => {
    const prompt = buildStepPrompt({
      task: { title: "T", instruction: "Goal" },
      step: { ordinal: 2, title: "Second", instruction: "Do second" },
      priorOutputs: ["first done"]
    });
    expect(prompt).toContain("Goal");
    expect(prompt).toContain("Second");
    expect(prompt).toContain("first done");
  });

  it("notes when there are no earlier outputs", () => {
    const prompt = buildStepPrompt({
      task: { title: null, instruction: "Goal" },
      step: { ordinal: 1, title: "First", instruction: "Do first" },
      priorOutputs: []
    });
    expect(prompt).not.toContain("Outputs from earlier steps");
  });
});
