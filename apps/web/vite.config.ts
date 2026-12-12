import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { fileURLToPath } from "node:url";

const p = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

// `vite build --mode demo` produces one self-contained HTML file: the whole app, engine included, runs in the browser.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "demo" ? [viteSingleFile()] : [])],
  define: mode === "demo" ? { "import.meta.env.VITE_DEMO": JSON.stringify("1") } : {},
  resolve: {
    alias: {
      "@buddy/shared": p("../../packages/shared/src/index.ts"),
      "@buddy/nlu": p("../../packages/nlu/src/index.ts"),
      "@buddy/risk": p("../../packages/risk/src/index.ts"),
      "@buddy/broker": p("../../packages/broker/src/index.ts"),
    },
  },
  server: { port: 5173, proxy: { "/api": "http://localhost:3000", "/ws": { target: "ws://localhost:3000", ws: true } } },
  optimizeDeps: { exclude: ["@ricky0123/vad-web", "onnxruntime-web"] },
  build: {
    outDir: mode === "demo" ? "dist-demo" : "dist", chunkSizeWarningLimit: 2000, emptyOutDir: true,
    // The desktop app's floating pill is a second page; the single-file web demo has no pill.
    ...(mode === "demo" ? {} : { rollupOptions: { input: { main: p("./index.html"), pill: p("./pill.html") } } }),
  },
}));
