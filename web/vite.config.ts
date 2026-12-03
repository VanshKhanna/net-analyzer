import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const proxy = {
  "/api": {
    target: process.env.NET_ANALYZER_API_URL ?? "http://127.0.0.1:8080",
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react()],
  server: {
    proxy,
    fs: {
      // Vite serves the shared fixture registry during development.
      allow: [fileURLToPath(new URL(".", import.meta.url)), fileURLToPath(new URL("../contracts", import.meta.url))],
    },
  },
  preview: { proxy },
});
