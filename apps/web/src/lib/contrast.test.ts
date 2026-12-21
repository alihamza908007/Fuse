import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseTokenBlock } from "./contrast";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const dark = parseTokenBlock(css, ":root");
const light = parseTokenBlock(css, '[data-theme="light"]');

const COLOR_TOKENS = [
  "--bg", "--surface", "--surface-raised", "--surface-inset", "--surface-hover",
  "--border", "--border-strong", "--border-subtle",
  "--text", "--text-secondary", "--text-muted", "--text-faint", "--text-on-accent",
  "--accent", "--accent-hover", "--accent-soft", "--accent-border",
  "--success", "--success-soft", "--danger", "--danger-soft", "--danger-border",
  "--warning", "--warning-soft", "--info", "--info-soft", "--focus-ring"
];

const PAIRS: Array<[string, string]> = [
  ["--text", "--bg"],
  ["--text", "--surface"],
  ["--text-secondary", "--surface"],
  ["--text-muted", "--surface"],
  ["--text-muted", "--surface-raised"],
  ["--text-faint", "--bg"],
  ["--text-faint", "--surface"],
  ["--text-faint", "--surface-raised"],
  ["--accent", "--surface"],
  ["--text-on-accent", "--accent"],
  ["--success", "--surface"],
  ["--danger", "--surface"],
  ["--info", "--surface"],
  ["--success", "--success-soft"],
  ["--danger", "--danger-soft"],
  ["--warning", "--warning-soft"],
  ["--info", "--info-soft"]
];

describe("design tokens", () => {
  it.each([["dark", dark], ["light", light]] as const)("%s theme defines every colour token", (_name, tokens) => {
    for (const token of COLOR_TOKENS) {
      expect(tokens[token], token).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  it.each([["dark", dark], ["light", light]] as const)("%s theme meets AA contrast for text pairs", (_name, tokens) => {
    for (const [fg, bg] of PAIRS) {
      expect(contrastRatio(tokens[fg]!, tokens[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("has no raw hex colours outside the token blocks", () => {
    const stripped = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/:root\s*\{[^}]*\}/, "")
      .replace(/\[data-theme="light"\]\s*\{[^}]*\}/, "");
    expect(stripped.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });

  it("keeps reduced-motion override", () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
  });
});
