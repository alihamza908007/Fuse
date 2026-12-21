"use client";

import { useEffect, useState } from "react";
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

  return (
    <div className={`theme-control${compact ? " compact" : ""}`} role="radiogroup" aria-label="Theme">
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={preference === option.value}
          className={`theme-option${preference === option.value ? " active" : ""}`}
          onClick={() => select(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
