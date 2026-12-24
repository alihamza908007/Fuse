"use client";

import { useEffect, useRef, useState } from "react";
import { NAV_ITEMS } from "../lib/navigation";
import { PALETTE_OPEN_EVENT } from "../lib/ui-events";
import ThemeControl from "./theme-control";

export default function SiteHeader({ active }: { active: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const main = document.getElementById("main");
    main?.setAttribute("inert", "");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      main?.removeAttribute("inert");
    };
  }, [menuOpen]);

  return (
    <header className="site-header">
      <a href="/" className="setup-brand site-brand">
        <span aria-hidden="true">F</span> FUSE
      </a>
      <nav id="primary-nav" aria-label="Primary" className={`site-nav${menuOpen ? " open" : ""}`}>
        {NAV_ITEMS.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className={`site-nav-link${item.href === active ? " nav-active" : ""}`}
            aria-current={item.href === active ? "page" : undefined}
            onClick={() => setMenuOpen(false)}
          >
            <span className="nav-glyph" aria-hidden="true">
              {item.glyph}
            </span>
            {item.label}
          </a>
        ))}
      </nav>
      <div className="site-header-actions">
        <button
          type="button"
          className="palette-trigger"
          aria-label="Command palette"
          onClick={() => window.dispatchEvent(new Event(PALETTE_OPEN_EVENT))}
        >
          <span aria-hidden="true">⌓</span>
          <span className="palette-trigger-text" aria-hidden="true">
            Command palette
          </span>
          <kbd aria-hidden="true">⌘K</kbd>
        </button>
        <ThemeControl compact />
        <button
          ref={menuButtonRef}
          type="button"
          className="nav-menu-button"
          aria-label="Menu"
          aria-expanded={menuOpen}
          aria-controls="primary-nav"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span aria-hidden="true">{menuOpen ? "✕" : "☰"}</span>
        </button>
      </div>
    </header>
  );
}
