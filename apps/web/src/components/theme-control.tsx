"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { getStoredTheme, setThemePreference, subscribeSystemTheme } from "../lib/theme-client";
import { THEME_CHANGE_EVENT } from "../lib/ui-events";
import type { ThemePreference } from "../lib/theme";

const OPTIONS: Array<{ value: ThemePreference; label: string }> = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" }
];

export default function ThemeControl({ compact = false }: { compact?: boolean }) {
  const [preference, setPreference] = useState<ThemePreference>("system");
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setPreference(getStoredTheme());
    const onThemeChange = () => setPreference(getStoredTheme());
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    const unsubscribeSystem = subscribeSystemTheme(() => {
      if (getStoredTheme() === "system") setThemePreference("system");
    });
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      unsubscribeSystem();
    };
  }, []);

  function select(value: ThemePreference) {
    setThemePreference(value);
    setPreference(value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % OPTIONS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + OPTIONS.length) % OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = OPTIONS.length - 1;
    }
    if (nextIndex === null) return;
    const nextOption = OPTIONS[nextIndex];
    if (!nextOption) return;
    event.preventDefault();
    select(nextOption.value);
    optionRefs.current[nextIndex]?.focus();
  }

  return (
    <div className={`theme-control${compact ? " compact" : ""}`} role="radiogroup" aria-label="Theme">
      {OPTIONS.map((option, index) => (
        <button
          key={option.value}
          ref={(element) => { optionRefs.current[index] = element; }}
          type="button"
          role="radio"
          aria-checked={preference === option.value}
          tabIndex={preference === option.value ? 0 : -1}
          className={`theme-option${preference === option.value ? " active" : ""}`}
          onClick={() => select(option.value)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
