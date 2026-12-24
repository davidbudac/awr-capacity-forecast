import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("awrcap", {
  platform: process.platform,
  themeChanged: (theme: "system" | "light" | "dark") => ipcRenderer.send("theme", theme),
  onNavigate: (go: (path: string) => void) => {
    ipcRenderer.removeAllListeners("navigate");
    ipcRenderer.on("navigate", (_e, path: string) => go(path));
  },
} satisfies NonNullable<Window["awrcap"]>);
