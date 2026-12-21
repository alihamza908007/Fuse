"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { filterCommands, paletteCommands, type PaletteEntry } from "../lib/command-palette";
import { PALETTE_OPEN_EVENT } from "../lib/ui-events";

const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function focusableInside(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.hasAttribute("disabled") && element.getAttribute("aria-hidden") !== "true"
  );
}

export default function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const entries = useMemo(() => paletteCommands(), []);

  const allCommands = useMemo(() => entries.map((entry) => entry.command), [entries]);
  const filtered = useMemo(() => {
    const commands = filterCommands(allCommands, query);
    const byId = new Map(entries.map((entry) => [entry.command.id, entry]));
    return commands.map((command) => byId.get(command.id)).filter((entry): entry is PaletteEntry => Boolean(entry));
  }, [allCommands, entries, query]);

  function openPalette() {
    setQuery("");
    setActiveIndex(0);
    setOpen(true);
  }

  function closePalette() {
    setOpen(false);
  }

  function runEntry(entry: PaletteEntry) {
    setOpen(false);
    entry.run();
  }

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openPalette();
      }
    };
    const onOpenEvent = () => openPalette();
    window.addEventListener("keydown", onGlobalKeyDown);
    window.addEventListener(PALETTE_OPEN_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onGlobalKeyDown);
      window.removeEventListener(PALETTE_OPEN_EVENT, onOpenEvent);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();

    const onFocusIn = (event: FocusEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(event.target as Node)) {
        inputRef.current?.focus();
      }
    };
    document.addEventListener("focusin", onFocusIn);

    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closePalette();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (filtered.length ? (index + 1) % filtered.length : 0));
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (filtered.length ? (index - 1 + filtered.length) % filtered.length : 0));
        return;
      }
      if (event.key === "Enter") {
        const entry = filtered[activeIndex];
        if (entry) {
          event.preventDefault();
          runEntry(entry);
        }
        return;
      }
      if (event.key === "Tab") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = focusableInside(dialog);
        if (focusables.length === 0) {
          event.preventDefault();
          inputRef.current?.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (!dialog.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, filtered, activeIndex]);

  if (!open) return null;

  const activeCommand = filtered[activeIndex]?.command;

  return (
    <div
      className="command-palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePalette();
      }}
    >
      <div
        ref={dialogRef}
        className="command-palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div className="command-palette-input-row">
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search commands"
            aria-expanded={open}
            aria-controls="palette-listbox"
            aria-activedescendant={activeCommand ? `palette-option-${activeCommand.id}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            placeholder="Type a command or search…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
          />
          <button
            type="button"
            className="command-palette-close"
            aria-label="Close command palette"
            onClick={closePalette}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        <ul id="palette-listbox" role="listbox" aria-label="Commands" className="command-palette-list">
          {filtered.length === 0 && (
            <li className="command-palette-empty" role="presentation">
              No matching commands.
            </li>
          )}
          {filtered.map((entry, index) => (
            <li
              key={entry.command.id}
              id={`palette-option-${entry.command.id}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`command-palette-option${index === activeIndex ? " active" : ""}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => runEntry(entry)}
            >
              <span className="command-palette-option-label">
                <span className="command-palette-group">{entry.command.group}</span>
                {entry.command.label}
              </span>
              {entry.command.hint && <span className="command-palette-hint">{entry.command.hint}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
