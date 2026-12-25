import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
const listeners = new Set<() => void>();
const current = (): Theme => (document.documentElement.dataset.theme as Theme | undefined) ?? "system";

export function setTheme(t: Theme) {
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try {
    if (t === "system") localStorage.removeItem("awrcap.theme");
    else localStorage.setItem("awrcap.theme", t);
  } catch {
    // The choice then lasts as long as the page.
  }
  window.awrcap?.themeChanged(t);
  for (const l of listeners) l();
}
export const useTheme = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), current);
