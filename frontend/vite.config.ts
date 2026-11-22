import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Built files are served by FastAPI at /dashboard/. In development, Vite
// proxies API calls to the backend on port 8000.
export default defineConfig({
  base: "/dashboard/",
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  build: { outDir: "dist", sourcemap: false },
});
