import { describe, expect, it } from "vitest";
import { NAV_ITEMS } from "./navigation";

describe("navigation items", () => {
  it("lists the full ordered set of primary destinations", () => {
    expect(NAV_ITEMS.map((item) => item.href)).toEqual([
      "/",
      "/tasks",
      "/skills",
      "/mcp",
      "/memory",
      "/automation",
      "/command-center",
      "/models",
      "/settings"
    ]);
  });

  it("has unique hrefs and searchable metadata for every item", () => {
    expect(new Set(NAV_ITEMS.map((item) => item.href)).size).toBe(NAV_ITEMS.length);
    expect(NAV_ITEMS.every((item) => item.label.length > 0 && item.glyph.length > 0 && item.keywords.length > 0)).toBe(true);
  });
});
