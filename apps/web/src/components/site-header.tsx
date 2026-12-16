const NAV_ITEMS = [
  { href: "/", label: "Chat" },
  { href: "/tasks", label: "Tasks" },
  { href: "/skills", label: "Skills" },
  { href: "/mcp", label: "MCP" },
  { href: "/memory", label: "Memory" },
  { href: "/automation", label: "Automation" },
  { href: "/command-center", label: "Command Center" },
  { href: "/setup", label: "Setup" }
] as const;

export default function SiteHeader({ active }: { active: string }) {
  return (
    <header className="memory-header">
      <a href="/" className="setup-brand"><span>F</span> FUSE</a>
      <nav aria-label="Primary">
        {NAV_ITEMS.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className={item.href === active ? "nav-active" : undefined}
            aria-current={item.href === active ? "page" : undefined}
          >
            {item.label}
          </a>
        ))}
      </nav>
    </header>
  );
}
