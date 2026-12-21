import { NAV_ITEMS } from "./navigation";
import { setThemePreference } from "./theme-client";

export type PaletteCommand = {
  id: string;
  label: string;
  hint?: string;
  group: "Navigate" | "Actions";
  keywords: string[];
};

export type PaletteEntry = { command: PaletteCommand; run: () => void };

export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return commands;
  return commands.filter((command) => {
    const haystack = `${command.label} ${command.keywords.join(" ")}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function paletteCommands(): PaletteEntry[] {
  const navigation: PaletteEntry[] = NAV_ITEMS.map((item) => ({
    command: {
      id: item.href === "/" ? "nav-chat" : `nav-${item.href.slice(1).replaceAll("/", "-")}`,
      label: item.label,
      hint: item.href,
      group: "Navigate",
      keywords: [...item.keywords]
    },
    run: () => window.location.assign(item.href)
  }));

  const actions: PaletteEntry[] = [
    {
      command: {
        id: "toggle-theme",
        label: "Toggle theme",
        hint: "Dark / Light",
        group: "Actions",
        keywords: ["theme", "dark", "light", "appearance"]
      },
      run: () => {
        const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
        setThemePreference(next);
      }
    },
    {
      command: {
        id: "open-chat",
        label: "Go to chat",
        hint: "/",
        group: "Actions",
        keywords: ["chat", "conversation", "home"]
      },
      run: () => window.location.assign("/")
    }
  ];

  return [...navigation, ...actions];
}
