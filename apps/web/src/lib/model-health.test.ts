import { describe, expect, it } from "vitest";
import {
  buildModelWarnings,
  classifyMemoryPressure,
  isLargeModel,
  parameterBillions,
  sortInstalledModels
} from "./model-health";

describe("model health helpers", () => {
  it("classifies memory pressure thresholds", () => {
    expect(classifyMemoryPressure(0, 0)).toBe("low");
    expect(classifyMemoryPressure(39, 100)).toBe("low");
    expect(classifyMemoryPressure(40, 100)).toBe("elevated");
    expect(classifyMemoryPressure(69.9, 100)).toBe("elevated");
    expect(classifyMemoryPressure(70, 100)).toBe("high");
  });

  it("parses parameter counts in billions", () => {
    expect(parameterBillions("566.70M")).toBeCloseTo(0.5667, 3);
    expect(parameterBillions("20.9B")).toBeCloseTo(20.9);
    expect(parameterBillions("nonsense")).toBe(0);
    expect(parameterBillions(null)).toBe(0);
  });

  it("identifies large models by parameter count or footprint", () => {
    expect(isLargeModel({ parameterSize: "14B", sizeBytes: 1 })).toBe(true);
    expect(isLargeModel({ parameterSize: "13B", sizeBytes: 1 })).toBe(true);
    expect(isLargeModel({ parameterSize: "7B", sizeBytes: 8 * 1024 ** 3 })).toBe(true);
    expect(isLargeModel({ parameterSize: "7B", sizeBytes: 4 * 1024 ** 3 })).toBe(false);
  });

  it("warns about more than two large loaded models", () => {
    const warnings = buildModelWarnings(
      [
        { name: "a", parameterSize: "14B", sizeBytes: 0 },
        { name: "b", parameterSize: "20B", sizeBytes: 0 },
        { name: "c", parameterSize: "32B", sizeBytes: 0 }
      ],
      "elevated"
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("a");
    expect(warnings[0]).toContain("b");
    expect(warnings[0]).toContain("c");
  });

  it("does not warn for two large models or low pressure", () => {
    expect(
      buildModelWarnings(
        [
          { name: "a", parameterSize: "14B", sizeBytes: 0 },
          { name: "b", parameterSize: "20B", sizeBytes: 0 }
        ],
        "low"
      )
    ).toEqual([]);
  });

  it("warns on high memory pressure", () => {
    expect(buildModelWarnings([], "high")[0]).toMatch(/memory pressure/i);
  });

  it("sorts installed models tool-capable first then by name without mutating input", () => {
    const input = [
      { name: "zeta:latest", capabilities: ["completion"], sizeBytes: 1 },
      { name: "embed:latest", capabilities: ["embedding"], sizeBytes: 1 },
      { name: "beta:latest", capabilities: ["completion", "tools"], sizeBytes: 1 },
      { name: "alpha:latest", capabilities: ["completion", "tools"], sizeBytes: 1 }
    ];
    expect(sortInstalledModels(input).map((model) => model.name)).toEqual([
      "alpha:latest",
      "beta:latest",
      "embed:latest",
      "zeta:latest"
    ]);
    expect(input.map((model) => model.name)).toEqual([
      "zeta:latest",
      "embed:latest",
      "beta:latest",
      "alpha:latest"
    ]);
  });
});
