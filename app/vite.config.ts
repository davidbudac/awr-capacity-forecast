import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = `http://127.0.0.1:${process.env.AWRCAP_PORT ?? 7820}`;

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true, target: "es2024", chunkSizeWarningLimit: 900 },
  server: { port: 7821, strictPort: true, proxy: { "/api": api, "/desktop": api, "/calendar.ics": api, "/metrics": api } },
});
