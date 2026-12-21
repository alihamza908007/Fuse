import { describe, expect, it } from "vitest";
import { parseThemePreference, resolveTheme, THEME_STORAGE_KEY, themeInitScript } from "./theme";

describe("theme helpers", () => {
  it("parses stored preferences with a system fallback", () => {
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference("sepia")).toBe("system");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("system")).toBe("system");
  });

  it("resolves explicit and system preferences", () => {
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("builds an init script that tolerates unavailable storage and matchMedia", () => {
    const script = themeInitScript();
    expect(THEME_STORAGE_KEY).toBe("fuse-theme");
    expect(script).toContain("fuse-theme");
    expect(script).toContain("dataset.theme");
    expect(script).toContain("matchMedia");
    expect(script).toContain("try");

    const doc = { documentElement: { dataset: {} as Record<string, string> } };
    const run = new Function("localStorage", "document", "window", script);
    expect(() =>
      run(
        {
          getItem() {
            throw new Error("denied");
          }
        },
        doc,
        {}
      )
    ).not.toThrow();
    expect(doc.documentElement.dataset.theme).toBe("dark");

    const lightDoc = { documentElement: { dataset: {} as Record<string, string> } };
    run(
      { getItem: () => null },
      lightDoc,
      { matchMedia: () => ({ matches: false }) }
    );
    expect(lightDoc.documentElement.dataset.theme).toBe("light");
  });

  it("uses a valid stored preference before the system preference", () => {
    const doc = { documentElement: { dataset: {} as Record<string, string> } };
    const run = new Function("localStorage", "document", "window", themeInitScript());
    run(
      { getItem: (key: string) => (key === "fuse-theme" ? "light" : null) },
      doc,
      { matchMedia: () => ({ matches: true }) }
    );
    expect(doc.documentElement.dataset.theme).toBe("light");
  });
});
