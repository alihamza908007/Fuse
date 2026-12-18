import { describe, expect, test } from "vitest";
import { slugify } from "./slug";

describe("slugify", () => {
  test("lowercases and hyphenates", () => {
    expect(slugify("GitNexus CLI", new Set())).toBe("gitnexus-cli");
  });
  test("truncates to 64 chars", () => {
    const slug = slugify("a".repeat(100), new Set());
    expect(slug.length).toBeLessThanOrEqual(64);
  });
  test("collision appends a deterministic hash suffix", () => {
    const taken = new Set(["dup"]);
    const slug = slugify("dup", taken);
    expect(slug).not.toBe("dup");
    expect(slug.startsWith("dup-")).toBe(true);
  });
  test("falls back to a non-empty slug when the name has no slug characters", () => {
    expect(slugify("!!!", new Set())).toBe("skill");
  });
  test("keeps colliding long slugs within 64 characters", () => {
    const base = "a".repeat(64);
    const slug = slugify(base, new Set([base]));
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug).not.toBe(base);
  });
});
