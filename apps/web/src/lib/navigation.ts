export const NAV_ITEMS = [
  { href: "/", label: "Chat", glyph: "◈", keywords: ["chat", "conversation", "home", "assistant"] },
  { href: "/tasks", label: "Tasks", glyph: "✓", keywords: ["tasks", "work", "approvals", "artifacts"] },
  { href: "/skills", label: "Skills", glyph: "✧", keywords: ["skills", "instructions", "capabilities"] },
  { href: "/mcp", label: "MCP", glyph: "⬡", keywords: ["mcp", "servers", "tools", "protocol"] },
  { href: "/memory", label: "Memory", glyph: "◉", keywords: ["memory", "dream", "search", "markdown"] },
  { href: "/automation", label: "Automation", glyph: "↻", keywords: ["automation", "schedules", "reminders", "quiet hours"] },
  { href: "/command-center", label: "Command Center", glyph: "⌂", keywords: ["command center", "status", "overview", "home"] },
  { href: "/models", label: "Models", glyph: "▦", keywords: ["models", "ollama", "roles", "health", "running"] },
  { href: "/settings", label: "Settings", glyph: "⚙", keywords: ["settings", "directories", "limits", "roots", "quiet hours", "dream"] }
] as const;
