import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      // Vite serves the shared fixture registry during development.
      allow: [fileURLToPath(new URL(".", import.meta.url)), fileURLToPath(new URL("../contracts", import.meta.url))],
    },
  },
});
