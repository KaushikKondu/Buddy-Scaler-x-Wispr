import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@buddy/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)) } },
  server: { port: 5173, proxy: { "/api": "http://localhost:3000", "/ws": { target: "ws://localhost:3000", ws: true } } },
  optimizeDeps: { exclude: ["@ricky0123/vad-web", "onnxruntime-web"] },
  build: { outDir: "dist", chunkSizeWarningLimit: 2000 },
});
