import { describe, expect, it } from "vitest";
import { filterCommands, paletteCommands, type PaletteCommand } from "./command-palette";

const commands: PaletteCommand[] = [
  { id: "nav-models", label: "Models", hint: "/models", group: "Navigate", keywords: ["ollama", "roles", "model management"] },
  { id: "nav-settings", label: "Settings", hint: "/settings", group: "Navigate", keywords: ["directories", "quiet hours", "dream"] },
  { id: "act-theme", label: "Toggle theme", group: "Actions", keywords: ["dark", "light"] }
];

describe("command palette filtering", () => {
  it("returns commands unchanged for an empty query", () => {
    expect(filterCommands(commands, "")).toBe(commands);
    expect(filterCommands(commands, "   ")).toEqual(commands);
  });

  it("matches case-insensitively on label and keywords", () => {
    expect(filterCommands(commands, "SET").map((command) => command.id)).toEqual(["nav-settings"]);
    expect(filterCommands(commands, "quiet")).toEqual([commands[1]]);
    expect(filterCommands(commands, "zzzz")).toEqual([]);
  });

  it("requires every token to match", () => {
    expect(filterCommands(commands, "model roles").map((command) => command.id)).toEqual(["nav-models"]);
    expect(filterCommands(commands, "model quiet")).toEqual([]);
  });

  it("builds navigation and benign actions", () => {
    const entries = paletteCommands();
    const commands = entries.map((entry) => entry.command);
    expect(commands.some((command) => command.id.startsWith("nav-") && command.hint === "/models")).toBe(true);
    expect(commands.some((command) => command.label === "Settings" && command.hint === "/settings")).toBe(true);
    expect(commands.some((command) => command.id === "toggle-theme")).toBe(true);
    expect(commands.some((command) => /^(cancel|delete|remove|restore)/.test(command.id))).toBe(false);
  });
});
