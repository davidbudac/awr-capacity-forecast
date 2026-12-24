/// <reference types="vite/client" />

/** What the desktop shell puts on the window (electron/preload.ts). */
interface Window {
  awrcap?: {
    platform: string;
    themeChanged(theme: "system" | "light" | "dark"): void;
    onNavigate(go: (path: string) => void): void;
  };
}
