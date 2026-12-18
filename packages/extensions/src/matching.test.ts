import { describe, expect, it } from "vitest";
import { buildSkillContext, cosine, keywordScore, scoreSkills } from "./matching";

const skills = [
  { slug: "gitnexus-cli", name: "GitNexus CLI", description: "Use GitNexus CLI commands", instructions: "instructions for gitnexus" },
  { slug: "proactivity", name: "Proactivity", description: "Schedules reminders", instructions: "proactivity instructions" }
];

describe("keywordScore", () => {
  it("computes keyword overlap", () => {
    expect(keywordScore("how do I use gitnexus", skills[0]!)).toBe(1);
  });
  it("returns 0 for unrelated text", () => {
    expect(keywordScore("quantum flux capacitor", skills[0]!)).toBe(0);
  });
});

describe("cosine", () => {
  it("identifies identical vectors", () => {
    expect(cosine([1, 0, 0], [1, 0, 0])).toBeCloseTo(1);
  });
  it("identifies orthogonal vectors", () => {
    expect(cosine([1, 0, 0], [0, 1, 0])).toBeCloseTo(0);
  });
});

describe("scoreSkills", () => {
  it("selects top matches with minScore and caps at autoMatchLimit", () => {
    const selected = scoreSkills(skills, "how do I use gitnexus", { minScore: 0.35 });
    expect(selected.map((entry) => entry.skill.slug)).toEqual(["gitnexus-cli"]);
  });
  it("unions explicitly requested skills", () => {
    const selected = scoreSkills(skills, "irrelevant text here", { minScore: 0.9, requestedSkills: ["proactivity"] });
    expect(selected.map((entry) => entry.skill.slug)).toContain("proactivity");
  });
});

describe("buildSkillContext", () => {
  it("caps per-skill instructions and the aggregate budget", () => {
    const long = { ...skills[0]!, instructions: "x".repeat(20000) };
    const block = buildSkillContext([long, skills[1]!], { maxInstructionsChars: 100, tokenBudget: 30 });
    expect(block.skills).toHaveLength(1);
    expect(block.truncated).toBe(true);
    expect(block.skills[0]?.instructions.length).toBe(100);
  });
  it("keeps the first skill within a tight aggregate token budget", () => {
    const long = { ...skills[0]!, instructions: "x".repeat(20000) };
    const block = buildSkillContext([long, skills[1]!], { maxInstructionsChars: 100, tokenBudget: 5 });
    expect(block.skills).toHaveLength(1);
    expect(block.skills[0]!.instructions.length).toBeLessThanOrEqual(20);
    expect(block.truncated).toBe(true);
  });
});

