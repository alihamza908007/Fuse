import type React from "react";
import SiteHeader from "./site-header";
import CommandPalette from "./command-palette";

export default function AppShell({
  active,
  className,
  children
}: {
  active: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <SiteHeader active={active} />
      <main id="main" tabIndex={-1} className={className}>
        {children}
      </main>
      <CommandPalette />
    </>
  );
}
