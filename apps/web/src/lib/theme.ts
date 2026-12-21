export type ThemePreference = "dark" | "light" | "system";

export const THEME_STORAGE_KEY = "fuse-theme";

export function parseThemePreference(value: unknown): ThemePreference {
  return value === "dark" || value === "light" || value === "system" ? value : "system";
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): "dark" | "light" {
  if (preference === "system") return systemPrefersDark ? "dark" : "light";
  return preference;
}

export function themeInitScript(): string {
  return `(function(){try{var stored=null;try{stored=localStorage.getItem("${THEME_STORAGE_KEY}");}catch(e){}var preference=stored==="light"||stored==="dark"||stored==="system"?stored:"system";var dark=true;if(preference==="system"){try{dark=typeof window!=="undefined"&&window.matchMedia?window.matchMedia("(prefers-color-scheme: dark)").matches:true;}catch(e){dark=true;}}var theme=preference==="system"?(dark?"dark":"light"):preference;document.documentElement.dataset.theme=theme;}catch(e){try{document.documentElement.dataset.theme="dark";}catch(e2){}}})();`;
}
